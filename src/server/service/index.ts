import { Prisma, ProviderStatus } from "@prisma/client";
import { sourceRefSchema, type SourceRef } from "@/lib/schemas";
import { prisma } from "@/server/db";
import { getPetBasic, getPetCareContext, validatePetSource } from "@/server/pets/world";
import { recordPetEvent } from "@/server/pets/events";
import { getCarePlanAdapter, type CarePlanDraft, type CarePlanTask } from "@/server/ai";
import { assertBookableProvider } from "@/server/providers";

export class ServiceError extends Error {
  constructor(public readonly code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "INVALID_INPUT" | "BOOKING_STATE_CONFLICT", message: string) { super(message); }
}

export type ServiceRequestInput = { ownerUserId: string; petId: string; type: "home_feeding" | "boarding"; district: string; startAt: Date | string; endAt?: Date | string | null; budgetCny?: number | string | null; note?: string | null };
export type CarePlanTaskInput = { id: string; title: string; instruction: string; sourceRef: unknown; origin?: "confirmed_profile" | "general_guidance"; needsConfirmation?: boolean };
export type BookingInput = { requestId: string; providerId: string; ownerUserId: string; petId?: string; authorizationScopes?: string[] };
export type VisitInput = { bookingId: string; providerUserId: string; clientRequestId: string; taskResults: unknown; note?: string | null; mediaIds?: string[] };

const allowedScopes = new Set(["pet_profile", "address", "door", "phone"]);
const allowedTransitions: Record<string, string[]> = {
  pending: ["confirmed", "declined", "cancelled"],
  confirmed: ["in_service", "cancelled"],
  in_service: ["completed", "cancelled"],
  completed: [],
  declined: [],
  cancelled: [],
};

function asTasks(value: unknown): CarePlanTaskInput[] { return Array.isArray(value) ? value.filter((item): item is CarePlanTaskInput => Boolean(item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string" && typeof (item as Record<string, unknown>).title === "string" && typeof (item as Record<string, unknown>).instruction === "string")) : []; }
function genericSourceRef(): SourceRef { return { kind: "general_guidance", path: "general_guidance", displayLabel: "待确认的通用照护建议" }; }
function decimal(value: number | string | null | undefined) { return value === null || value === undefined || value === "" ? null : new Prisma.Decimal(value); }
function date(value: Date | string) { return value instanceof Date ? value : new Date(value); }

export async function normalizeCarePlanTasks(petId: string, input: unknown): Promise<CarePlanTask[]> {
  const tasks = asTasks(input);
  const normalized: CarePlanTask[] = [];
  for (const task of tasks) {
    const parsed = sourceRefSchema.safeParse(task.sourceRef);
    const valid = parsed.success && await validatePetSource(petId, parsed.data);
    const sourceRef = valid && parsed.success ? parsed.data : genericSourceRef();
    normalized.push({ id: task.id, title: task.title, instruction: task.instruction, sourceRef, origin: valid && parsed.success && parsed.data.kind === "pet_profile" ? "confirmed_profile" : "general_guidance" });
  }
  return normalized;
}

export async function createServiceRequest(input: ServiceRequestInput) {
  const pet = await getPetCareContext(input.petId, input.ownerUserId);
  if (!pet) throw new ServiceError("FORBIDDEN", "只能为自己的宠物创建需求");
  return prisma.serviceRequest.create({ data: { ownerId: input.ownerUserId, petId: input.petId, type: input.type, district: input.district, startAt: date(input.startAt), endAt: input.endAt ? date(input.endAt) : null, budgetCny: decimal(input.budgetCny), note: input.note ?? null, status: "open" } });
}

export async function getServiceRequestForUser(requestId: string, viewerUserId: string) {
  const request = await prisma.serviceRequest.findUnique({ where: { id: requestId }, include: { pet: { select: { id: true, name: true, species: true } }, carePlans: { orderBy: { version: "desc" } }, bookings: { orderBy: { createdAt: "desc" } } } });
  if (!request) return null;
  if (request.ownerId === viewerUserId) return request;
  const providerBooking = request.bookings.find((booking) => booking.providerId && ["confirmed", "in_service", "completed"].includes(booking.status));
  if (providerBooking) {
    const provider = await prisma.providerProfile.findFirst({ where: { id: providerBooking.providerId, userId: viewerUserId, status: ProviderStatus.approved }, select: { id: true } });
    if (provider) {
      // A provider works from the booking workspace. Keep this endpoint from
      // leaking the owner's free-form request note or unrelated bookings.
      return { ...request, note: null, carePlans: [], bookings: [] };
    }
  }
  throw new ServiceError("FORBIDDEN", "你无权查看这条服务需求");
}

function fallbackDraft(context: NonNullable<Awaited<ReturnType<typeof getPetCareContext>>>): CarePlanDraft {
  const diet = context.profile.diet;
  return { mode: "fake", tasks: [{ id: "task-feed", title: "按主人确认的安排喂食", instruction: diet ?? "请按主人确认的饮食安排执行", sourceRef: { kind: diet ? "pet_profile" : "general_guidance", path: diet ? "diet" : "general_guidance", displayLabel: diet ? `${context.name}的饮食习惯` : "待确认的通用照护建议" }, origin: diet ? "confirmed_profile" : "general_guidance" }, { id: "task-note", title: "记录实际照护情况", instruction: "完成后记录实际情况，并把需要主人知道的内容写入备注。", sourceRef: genericSourceRef(), origin: "general_guidance" }] };
}

export async function generateCarePlan(requestId: string, ownerUserId: string) {
  const request = await getServiceRequestForUser(requestId, ownerUserId);
  if (!request || request.ownerId !== ownerUserId) throw new ServiceError("FORBIDDEN", "只有需求主人可以生成照护方案");
  const context = await getPetCareContext(request.petId, ownerUserId);
  if (!context) throw new ServiceError("FORBIDDEN", "无法读取当前宠物档案");
  const adapter = getCarePlanAdapter();
  let draft: CarePlanDraft;
  try { draft = await adapter.generate({ petName: context.name, profile: { ...context.profile } }); } catch { try { draft = await adapter.generate({ petName: context.name, profile: { ...context.profile } }); } catch { draft = fallbackDraft(context); } }
  const tasks = await normalizeCarePlanTasks(request.petId, draft.tasks);
  await prisma.usageLog.create({ data: { userId: ownerUserId, feature: "care_plan", mode: draft.mode, model: draft.model ?? null } });
  const maxVersion = await prisma.carePlan.aggregate({ where: { requestId }, _max: { version: true } });
  const version = (maxVersion._max.version ?? 0) + 1;
  return prisma.carePlan.create({ data: { requestId, petId: request.petId, version, tasks: tasks as unknown as Prisma.InputJsonValue, sourceRefs: tasks.map((task) => task.sourceRef) as unknown as Prisma.InputJsonValue, status: "draft" } });
}

export async function confirmCarePlan(planId: string, ownerUserId: string, taskUpdates?: unknown) {
  const plan = await prisma.carePlan.findUnique({ where: { id: planId } });
  if (!plan) throw new ServiceError("NOT_FOUND", "照护方案不存在");
  const request = await prisma.serviceRequest.findUnique({ where: { id: plan.requestId }, select: { ownerId: true } });
  if (!request || request.ownerId !== ownerUserId) throw new ServiceError("FORBIDDEN", "只有需求主人可以确认照护方案");
  if (plan.status !== "draft") throw new ServiceError("CONFLICT", "已确认的照护方案不能直接改写，请生成新版本");
  const tasks = await normalizeCarePlanTasks(plan.petId, taskUpdates === undefined ? plan.tasks : taskUpdates);
  if (!tasks.length) throw new ServiceError("INVALID_INPUT", "照护方案至少需要一条任务");
  return prisma.carePlan.update({ where: { id: planId }, data: { tasks: tasks as unknown as Prisma.InputJsonValue, sourceRefs: tasks.map((task) => task.sourceRef) as unknown as Prisma.InputJsonValue, status: "confirmed", confirmedBy: ownerUserId, confirmedAt: new Date() } });
}

async function bookingWithActor(bookingId: string, viewerUserId: string) {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, include: { request: true, report: true } });
  if (!booking) throw new ServiceError("NOT_FOUND", "预约不存在");
  const owner = booking.ownerId === viewerUserId;
  const provider = Boolean(await prisma.providerProfile.findFirst({ where: { id: booking.providerId, userId: viewerUserId, status: ProviderStatus.approved }, select: { id: true } }));
  if (!owner && !provider) throw new ServiceError("FORBIDDEN", "你无权访问这条预约");
  return { booking, owner, provider };
}

export async function createBooking(input: BookingInput) {
  const request = await prisma.serviceRequest.findUnique({ where: { id: input.requestId }, include: { carePlans: { where: { status: "confirmed" }, orderBy: { version: "desc" }, take: 1 } } });
  if (!request || request.ownerId !== input.ownerUserId) throw new ServiceError("FORBIDDEN", "只能为自己的服务需求预约");
  if (input.petId && input.petId !== request.petId) throw new ServiceError("FORBIDDEN", "预约宠物与需求不一致");
  const plan = request.carePlans[0];
  if (!plan) throw new ServiceError("CONFLICT", "请先确认照护方案");
  const [provider, pet] = await Promise.all([
    assertBookableProvider(input.providerId),
    getPetBasic(request.petId),
  ]);
  if (!pet || !provider.serviceTypes.includes(request.type) || !provider.districts.includes(request.district) || !provider.species.includes(pet.species)) {
    throw new ServiceError("CONFLICT", "该服务方不符合本次需求的服务方式、区域或物种条件");
  }
  const scopes = (input.authorizationScopes ?? []).filter((scope) => allowedScopes.has(scope));
  return prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findFirst({ where: { requestId: request.id, providerId: input.providerId, status: { notIn: ["declined", "cancelled"] } }, orderBy: { createdAt: "desc" } });
    if (existing) return existing;
    const anotherActive = await tx.booking.findFirst({ where: { requestId: request.id, status: { notIn: ["declined", "cancelled"] } }, select: { id: true } });
    if (anotherActive) throw new ServiceError("CONFLICT", "这条需求已经有进行中的预约");
    const booking = await tx.booking.create({ data: { requestId: request.id, carePlanId: plan.id, carePlanVersion: plan.version, providerId: input.providerId, ownerId: request.ownerId, petId: request.petId, authorizedScopes: scopes } });
    await tx.serviceRequest.update({ where: { id: request.id }, data: { status: "booked" } });
    return booking;
  });
}

export async function getBookingForUser(bookingId: string, viewerUserId: string) {
  const { booking, owner, provider } = await bookingWithActor(bookingId, viewerUserId);
  const [plan, providerProfile, pet, visit] = await Promise.all([
    booking.carePlanId ? prisma.carePlan.findUnique({ where: { id: booking.carePlanId }, select: { id: true, version: true, tasks: true } }) : null,
    prisma.providerProfile.findUnique({ where: { id: booking.providerId }, select: { id: true, type: true, businessName: true, userId: true } }),
    getPetBasic(booking.petId),
    prisma.visit.findFirst({ where: { bookingId }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, taskResults: true, note: true, mediaIds: true } }),
  ]);
  const accepted = ["confirmed", "in_service", "completed"].includes(booking.status);
  // Service-request notes may contain addresses, gate instructions or phone
  // numbers. Keep them private even when the provider has the general
  // `pet_profile` scope; those sensitive fields are exposed only through the
  // explicitly authorized care context and are audited there.
  const visibleRequest = owner ? booking.request : { ...booking.request, note: null };
  return { ...booking, request: visibleRequest, authorizedScopes: owner || (provider && accepted) ? booking.authorizedScopes : [], plan: owner || accepted ? plan : null, provider: providerProfile, pet, visit: owner || accepted ? visit : null };
}

export async function transitionBooking(bookingId: string, actorUserId: string, nextStatus: "confirmed" | "declined" | "in_service" | "completed" | "cancelled") {
  const { booking, owner, provider } = await bookingWithActor(bookingId, actorUserId);
  if (!allowedTransitions[booking.status]?.includes(nextStatus)) throw new ServiceError("BOOKING_STATE_CONFLICT", `不能从 ${booking.status} 变为 ${nextStatus}`);
  if (["confirmed", "declined", "in_service", "completed"].includes(nextStatus) && !provider) throw new ServiceError("FORBIDDEN", "只有该订单照护者可以执行此状态操作");
  if (nextStatus === "cancelled" && !owner && !provider) throw new ServiceError("FORBIDDEN", "只有订单双方可以取消预约");
  if (nextStatus === "completed" && (!booking.report || booking.report.status !== "confirmed")) throw new ServiceError("CONFLICT", "服务报告确认后才能完成预约");
  const updated = await prisma.booking.updateMany({ where: { id: bookingId, status: booking.status }, data: { status: nextStatus, confirmedAt: nextStatus === "confirmed" ? new Date() : undefined } });
  if (updated.count !== 1) throw new ServiceError("BOOKING_STATE_CONFLICT", "预约状态已变化，请刷新后重试");
  return prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
}

export async function checkInVisit(bookingId: string, providerUserId: string, clientRequestId: string) {
  const { booking, provider } = await bookingWithActor(bookingId, providerUserId);
  if (!provider) throw new ServiceError("FORBIDDEN", "只有该订单照护者可以签到");
  if (!["confirmed", "in_service"].includes(booking.status)) throw new ServiceError("BOOKING_STATE_CONFLICT", `当前状态 ${booking.status} 不能签到`);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.visit.findUnique({ where: { bookingId_clientRequestId: { bookingId, clientRequestId } } });
    if (existing) return existing;
    if (booking.status === "confirmed") await tx.booking.update({ where: { id: bookingId }, data: { status: "in_service" } });
    return tx.visit.create({ data: { bookingId, clientRequestId, status: "started", startedAt: new Date(), taskResults: {}, mediaIds: [] } });
  });
}

export async function submitVisit(input: VisitInput) {
  const { booking, provider } = await bookingWithActor(input.bookingId, input.providerUserId);
  if (!provider) throw new ServiceError("FORBIDDEN", "只有该订单照护者可以提交到访记录");
  if (booking.status !== "in_service") throw new ServiceError("BOOKING_STATE_CONFLICT", `当前状态 ${booking.status} 不能提交到访记录`);
  const plan = booking.carePlanId ? await prisma.carePlan.findUnique({ where: { id: booking.carePlanId }, select: { tasks: true } }) : null;
  const allowedTaskIds = new Set(Array.isArray(plan?.tasks) ? plan.tasks.flatMap((task) => task && typeof task === "object" && "id" in task && typeof task.id === "string" ? [task.id] : []) : []);
  const rawTaskResults = input.taskResults && typeof input.taskResults === "object" && !Array.isArray(input.taskResults) ? input.taskResults as Record<string, unknown> : {};
  const taskResults = Object.fromEntries(Object.entries(rawTaskResults).filter(([taskId, result]) => allowedTaskIds.has(taskId) && typeof result === "boolean"));
  return prisma.$transaction(async (tx) => {
    const existing = await tx.visit.findUnique({ where: { bookingId_clientRequestId: { bookingId: input.bookingId, clientRequestId: input.clientRequestId } } });
    if (existing?.status === "submitted") return existing;
    if (existing) return tx.visit.update({ where: { id: existing.id }, data: { status: "submitted", submittedAt: new Date(), taskResults: taskResults as Prisma.InputJsonValue, note: input.note ?? null, mediaIds: input.mediaIds ?? [] } });
    return tx.visit.create({ data: { bookingId: input.bookingId, clientRequestId: input.clientRequestId, status: "submitted", startedAt: new Date(), submittedAt: new Date(), taskResults: taskResults as Prisma.InputJsonValue, note: input.note ?? null, mediaIds: input.mediaIds ?? [] } });
  });
}

export async function createServiceReport(bookingId: string, providerUserId: string) {
  const { booking, provider } = await bookingWithActor(bookingId, providerUserId);
  if (!provider) throw new ServiceError("FORBIDDEN", "只有该订单照护者可以生成报告");
  const visit = await prisma.visit.findFirst({ where: { bookingId, status: "submitted" }, orderBy: { submittedAt: "desc" } });
  if (!visit) throw new ServiceError("CONFLICT", "提交到访记录后才能生成报告");
  const existing = await prisma.serviceReport.findUnique({ where: { bookingId } });
  if (existing) return existing;
  try {
    return await prisma.serviceReport.create({ data: { bookingId: booking.id, summary: visit.note ?? "照护者已提交实际任务记录", evidenceRefs: { taskResults: visit.taskResults, note: visit.note, mediaIds: visit.mediaIds }, status: "draft" } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return prisma.serviceReport.findUniqueOrThrow({ where: { bookingId } });
    }
    throw error;
  }
}

export async function confirmServiceReport(bookingId: string, providerUserId: string, summary?: string) {
  const { booking, provider } = await bookingWithActor(bookingId, providerUserId);
  if (!provider) throw new ServiceError("FORBIDDEN", "只有该订单照护者可以确认报告");
  const report = await prisma.serviceReport.findUnique({ where: { bookingId } });
  if (!report) throw new ServiceError("NOT_FOUND", "服务报告不存在");
  if (report.status === "confirmed" && booking.status === "completed") return report;
  if (report.status !== "draft") throw new ServiceError("CONFLICT", "报告当前不能确认");
  return prisma.$transaction(async (tx) => {
    const confirmed = await tx.serviceReport.update({ where: { id: report.id }, data: { summary: summary ?? report.summary, status: "confirmed", confirmedBy: providerUserId, confirmedAt: new Date() } });
    await tx.booking.update({ where: { id: bookingId }, data: { status: "completed" } });
    await recordPetEvent(tx, { petId: booking.petId, type: "service_completed", refType: "Booking", refId: booking.id, occurredAt: new Date(), visibility: "PRIVATE" });
    return confirmed;
  });
}

export async function getServiceReportForUser(bookingId: string, viewerUserId: string) {
  const { booking, owner, provider } = await bookingWithActor(bookingId, viewerUserId);
  const report = await prisma.serviceReport.findUnique({ where: { bookingId }, include: { booking: { include: { request: { include: { pet: { select: { id: true, name: true, species: true } } } } } } } });
  if (!report) throw new ServiceError("NOT_FOUND", "服务报告不存在");
  if (owner && (booking.status !== "completed" || report.status !== "confirmed")) throw new ServiceError("FORBIDDEN", "服务报告确认后才能查看");
  if (!owner && !provider) throw new ServiceError("FORBIDDEN", "你无权查看服务报告");
  return { ...report, booking: { ...report.booking, pet: report.booking.request.pet } };
}

export async function getServiceReportByIdForUser(reportId: string, viewerUserId: string) {
  const report = await prisma.serviceReport.findUnique({ where: { id: reportId }, select: { bookingId: true } });
  if (!report) throw new ServiceError("NOT_FOUND", "服务报告不存在");
  return getServiceReportForUser(report.bookingId, viewerUserId);
}

export async function confirmServiceReportById(reportId: string, providerUserId: string, summary?: string) {
  const report = await prisma.serviceReport.findUnique({ where: { id: reportId }, select: { bookingId: true } });
  if (!report) throw new ServiceError("NOT_FOUND", "服务报告不存在");
  return confirmServiceReport(report.bookingId, providerUserId, summary);
}

export async function createReview(bookingId: string, ownerUserId: string, rating: number, text?: string | null) {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
  if (!booking || booking.ownerId !== ownerUserId) throw new ServiceError("FORBIDDEN", "只有该订单宠主可以评价");
  if (booking.status !== "completed") throw new ServiceError("CONFLICT", "服务完成后才能评价");
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ServiceError("INVALID_INPUT", "评分必须是 1 到 5 的整数");
  const existing = await prisma.review.findUnique({ where: { bookingId_authorUserId: { bookingId, authorUserId: ownerUserId } } });
  if (existing) throw new ServiceError("CONFLICT", "一个订单只能评价一次");
  try {
    return await prisma.review.create({ data: { bookingId, authorUserId: ownerUserId, rating, text: text ?? null } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ServiceError("CONFLICT", "一个订单只能评价一次");
    throw error;
  }
}
