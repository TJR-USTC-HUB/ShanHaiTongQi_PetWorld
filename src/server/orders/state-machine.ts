import { Prisma, OrderStatusV13, OrderSource } from "@prisma/client";
import { ALL_SPECIES, providerCoversService, providerCoversSpecies } from "@/lib/contracts/service-type";
import { providerServesArea } from "./area";
import { prisma as defaultPrisma } from "@/server/db";
import { filterActiveIds } from "@/server/admin/managed-state";

export class OrderError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID_INPUT", message: string, public readonly status = code === "FORBIDDEN" ? 403 : code === "NOT_FOUND" ? 404 : code === "INVALID_INPUT" ? 400 : 409) { super(message); }
}

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatusV13, readonly OrderStatusV13[]>> = {
  DRAFT: ["NEEDS_INFO", "CANCELLED"],
  NEEDS_INFO: ["PLAN_REVIEW", "CANCELLED"],
  PLAN_REVIEW: ["PROVIDER_PENDING", "CANCELLED"],
  PROVIDER_PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["SUBMITTED", "CANCELLED"],
  SUBMITTED: ["ACCEPTANCE_PENDING", "CANCELLED"],
  ACCEPTANCE_PENDING: ["COMPLETED", "CANCELLED"],
  COMPLETED: ["ARCHIVED"],
  ARCHIVED: [],
  CANCELLED: [],
};

type Db = typeof defaultPrisma | Prisma.TransactionClient;

/** Reuse a caller's transaction so multi-step product actions commit together. */
function inTransaction<T>(db: Db, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return "$transaction" in db ? db.$transaction(work) : work(db);
}

/** A distance tier is inclusive at its upper bound. Keeping the tiers as
 * data makes pricing deterministic and lets the product configure them
 * without putting a pricing decision in the browser. */
export type DistancePriceTier = { maxDistanceM: number; priceCents: number };

export const DEFAULT_DISTANCE_PRICE_TIERS: readonly DistancePriceTier[] = [
  // Test fixture pricing for one cat, one 30-minute visit. These are
  // reference values, not a claim about real market prices.
  { maxDistanceM: 3_000, priceCents: 3_000 },
  { maxDistanceM: 5_000, priceCents: 3_500 },
  { maxDistanceM: 7_000, priceCents: 4_000 },
  { maxDistanceM: 9_000, priceCents: 4_500 },
];

/** Approved provider tiers are authoritative. Legacy demo profiles without
 * tiers continue to use the clearly marked test fixture prices above. */
export function providerPriceTiers(raw: unknown): readonly DistancePriceTier[] {
  if (raw === null || raw === undefined) return DEFAULT_DISTANCE_PRICE_TIERS;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) throw new OrderError("CONFLICT", "服务方阶梯报价配置无效");
  const tiers = raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new OrderError("CONFLICT", "服务方阶梯报价配置无效");
    const { maxDistanceM, priceCents } = item as Record<string, unknown>;
    if (!Number.isInteger(maxDistanceM) || !Number.isInteger(priceCents) || Number(maxDistanceM) < 1 || Number(priceCents) < 0) throw new OrderError("CONFLICT", "服务方阶梯报价配置无效");
    return { maxDistanceM: Number(maxDistanceM), priceCents: Number(priceCents) };
  }).sort((a, b) => a.maxDistanceM - b.maxDistanceM);
  if (tiers.some((tier, index) => index > 0 && (tier.maxDistanceM <= tiers[index - 1]!.maxDistanceM || tier.priceCents < tiers[index - 1]!.priceCents))) throw new OrderError("CONFLICT", "服务方阶梯报价配置无效");
  return tiers;
}

export function calculateDistanceTierQuote(distanceM: number, tiers: readonly DistancePriceTier[] = DEFAULT_DISTANCE_PRICE_TIERS) {
  if (!Number.isFinite(distanceM) || distanceM < 0) throw new OrderError("CONFLICT", "服务距离无效");
  const ordered = [...tiers].sort((a, b) => a.maxDistanceM - b.maxDistanceM);
  const tier = ordered.find((candidate) => distanceM <= candidate.maxDistanceM);
  if (!tier || !Number.isInteger(tier.priceCents) || tier.priceCents < 0) throw new OrderError("CONFLICT", "服务距离超出报价范围");
  return { distanceM, priceCents: tier.priceCents, tierMaxDistanceM: tier.maxDistanceM };
}

function haversineDistanceM(first: { latitude: number; longitude: number }, second: { latitude: number; longitude: number }) {
  const toRadians = (value: number) => value * Math.PI / 180;
  const latitudeDelta = toRadians(second.latitude - first.latitude);
  const longitudeDelta = toRadians(second.longitude - first.longitude);
  const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(toRadians(first.latitude)) * Math.cos(toRadians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function locationFromJson(value: unknown): { latitude: number; longitude: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  const location = data.serviceLocation && typeof data.serviceLocation === "object" && !Array.isArray(data.serviceLocation) ? data.serviceLocation as Record<string, unknown> : data;
  const latitude = typeof location.latitude === "number" ? location.latitude : typeof location.lat === "number" ? location.lat : null;
  const longitude = typeof location.longitude === "number" ? location.longitude : typeof location.lng === "number" ? location.lng : null;
  if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

const allRounder = (species: readonly string[]) => species.some((name) => ALL_SPECIES.test(name.trim()));

/** Return only approved, listed and bound providers within their own radius. */
export async function listCandidateProviders(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: { select: { species: true } } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== actorId) throw new OrderError("FORBIDDEN", "只有宠主可以查看候选服务方");
  const location = locationFromJson(order.pricingSnapshot) ?? locationFromJson(order.requestParsed);
  if (!location) return [];
  const rawProviders = await db.providerProfile.findMany({ where: { status: "approved", isListed: true, userId: { not: null } }, select: { id: true, userId: true, serviceTypes: true, species: true, districts: true, latitude: true, longitude: true, serviceRadiusM: true, demoFlag: true, businessName: true, type: true, priceText: true, tierPricing: true } });
  const { activeIds } = await filterActiveIds("providers", rawProviders.map((provider) => provider.id), db as unknown as Parameters<typeof filterActiveIds>[2]);
  const activeSet = new Set(activeIds);
  const providers = rawProviders.filter((provider) => activeSet.has(provider.id));
  return providers
    .filter((provider) => provider.userId !== order.ownerId)
    .filter((provider) => providerCoversService(provider.serviceTypes, order.serviceType) && providerCoversSpecies(provider.species, order.pet.species) && providerServesArea(provider.districts, order))
    .flatMap((provider) => {
      if (provider.latitude === null || provider.longitude === null || provider.serviceRadiusM === null) return [];
      const distanceM = Math.round(haversineDistanceM(location, { latitude: provider.latitude, longitude: provider.longitude }));
      if (distanceM > provider.serviceRadiusM) return [];
      try {
        const quote = calculateDistanceTierQuote(distanceM, providerPriceTiers(provider.tierPricing));
        return [{ providerId: provider.id, distanceM, serviceRadiusM: provider.serviceRadiusM, demo: provider.demoFlag, providerName: provider.businessName, providerType: provider.type, priceText: provider.priceText, quoteCents: quote.priceCents, tierMaxDistanceM: quote.tierMaxDistanceM,
          // 针对性推荐：专科（只接特定物种/地区）优先，全能兜底；同类按距离。理由写给主人看。
          specialty: allRounder(provider.species) ? "ALL" as const : "SPECIALIST" as const,
          reason: allRounder(provider.species) ? "全能：任何宠物、任何地区、三类服务都能接" : `专科：擅长${provider.species.join("、")}，更懂这类宠物，价格和距离都更合适` }];
      } catch { return []; }
    })
    .sort((first, second) => (first.specialty === second.specialty ? 0 : first.specialty === "SPECIALIST" ? -1 : 1) || first.distanceM - second.distanceM);
}

type CreateOrderInput = {
  ownerId: string;
  petId: string;
  source: OrderSource;
  requestId?: string;
  district?: string;
  requestRaw?: string;
  requestParsed?: Prisma.InputJsonValue;
  addressRef?: string | null;
  serviceAddressSnapshot?: Prisma.InputJsonValue;
  priceCents?: number;
  pricingSnapshot?: Prisma.InputJsonValue;
  providerId?: string;
  /** 服务类型：PET_HOME_VISIT / PET_GROOMING / DOG_WALKING；缺省为上门喂养照护 */
  serviceType?: string;
};

export async function createOrder(input: CreateOrderInput, db: Db = defaultPrisma) {
  const pet = await db.pet.findUnique({ where: { id: input.petId }, select: { id: true, ownerId: true } });
  if (!pet || pet.ownerId !== input.ownerId) throw new OrderError("FORBIDDEN", "只能为自己的宠物创建订单");
  if (input.providerId) {
    const provider = await db.providerProfile.findUnique({ where: { id: input.providerId }, select: { id: true, status: true, isListed: true, userId: true } });
    if (!provider || provider.status !== "approved" || !provider.isListed || !provider.userId) throw new OrderError("CONFLICT", "服务方当前不可接单");
  }
  return db.order.create({ data: {
    ownerId: input.ownerId, petId: input.petId, source: input.source,
    requestId: input.requestId ?? null,
    district: input.district ?? null, requestRaw: input.requestRaw ?? null,
    requestParsed: input.requestParsed, addressRef: input.addressRef ?? null,
    serviceAddressSnapshot: input.serviceAddressSnapshot, priceCents: input.priceCents ?? null,
    pricingSnapshot: input.pricingSnapshot, providerId: input.providerId ?? null,
    sourceLockedAt: new Date(), status: "DRAFT", serviceType: input.serviceType ?? "PET_HOME_VISIT",
  } });
}

function contractTasks(content: unknown) {
  const value = content && typeof content === "object" && !Array.isArray(content) ? content as Record<string, unknown> : {};
  const tasks = Array.isArray(value.tasks) ? value.tasks : [];
  return tasks.flatMap((task, sequenceNo) => {
    if (!task || typeof task !== "object" || Array.isArray(task)) return [];
    const item = task as Record<string, unknown>;
    if (typeof item.code !== "string" || typeof item.title !== "string" || typeof item.instruction !== "string") return [];
    const subject = item.subject && typeof item.subject === "object" && !Array.isArray(item.subject) ? item.subject as Record<string, unknown> : undefined;
    return [{
      code: item.code,
      // 多只宠物的订单里，同一代码的任务每只宠物一条，靠宠物 id 区分
      subjectKey: typeof subject?.petId === "string" ? subject.petId : "",
      subjectName: typeof subject?.name === "string" ? subject.name : null,
      title: item.title,
      instruction: item.instruction,
      sequenceNo,
      requiredEvidence: item.requiredEvidence ?? [],
      verificationQuestions: item.verificationQuestions ?? [],
    }];
  });
}

async function createVisitAndTasksInTransaction(tx: Prisma.TransactionClient, input: { orderId: string; sitterId: string; contractVersion: number; contractContent: unknown; idempotencyKey: string; actorId: string }) {
  const prior = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
  if (prior && typeof prior.payload === "object" && prior.payload && "visitId" in prior.payload && typeof prior.payload.visitId === "string") {
    const visit = await tx.visitV13.findUniqueOrThrow({ where: { id: prior.payload.visitId } });
    const tasks = await tx.taskV13.findMany({ where: { visitId: visit.id }, orderBy: { sequenceNo: "asc" } });
    return { visit, tasks };
  }
  const visit = await tx.visitV13.create({ data: { orderId: input.orderId, sitterId: input.sitterId } });
  const taskInputs = contractTasks(input.contractContent);
  if (taskInputs.length === 0) throw new OrderError("CONFLICT", "已确认协议没有可执行任务");
  const tasks = await Promise.all(taskInputs.map((task) => tx.taskV13.create({ data: { orderId: input.orderId, visitId: visit.id, contractVersion: input.contractVersion, code: task.code, subjectKey: task.subjectKey, subjectName: task.subjectName, sequenceNo: task.sequenceNo, title: task.title, instruction: task.instruction, requiredEvidence: task.requiredEvidence as Prisma.InputJsonValue, verificationQuestions: task.verificationQuestions as Prisma.InputJsonValue } })));
  await tx.orderEventV13.create({ data: { orderId: input.orderId, eventType: "TASKS_GENERATED", actorId: input.actorId, payload: { visitId: visit.id, taskIds: tasks.map((task) => task.id), contractVersion: input.contractVersion }, traceId: `tr_${crypto.randomUUID()}`, idempotencyKey: `${input.idempotencyKey}:tasks` } });
  return { visit, tasks };
}

/** Provider acceptance is the only path that confirms an order. It checks the
 * owner's active protocol, provider identity and quote, then creates the
 * visit/tasks in the same transaction as the status change. */
export async function acceptOrderByProvider(input: { orderId: string; providerUserId: string; quoteCents?: number; idempotencyKey: string }, db: Db = defaultPrisma) {
  if (input.quoteCents !== undefined && (!Number.isInteger(input.quoteCents) || input.quoteCents < 0)) throw new OrderError("CONFLICT", "报价必须是整数分");
  return inTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId }, include: { contracts: { where: { approvalStatus: "ACTIVE" }, orderBy: { version: "desc" }, take: 1 } } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (!order.providerId) throw new OrderError("CONFLICT", "订单尚未选择服务方");
    const provider = await tx.providerProfile.findFirst({ where: { id: order.providerId, userId: input.providerUserId, status: "approved", isListed: true }, select: { id: true } });
    if (!provider) throw new OrderError("FORBIDDEN", "只有订单绑定的已审核服务方可以接单");
    const prior = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
    if (prior) {
      const payload = prior.payload && typeof prior.payload === "object" && !Array.isArray(prior.payload) ? prior.payload as Record<string, unknown> : {};
      if (prior.eventType !== "PROVIDER_ACCEPTED" || prior.actorId !== input.providerUserId || (input.quoteCents !== undefined && payload.quoteCents !== input.quoteCents)) throw new OrderError("CONFLICT", "接单幂等键已用于另一项操作");
      const visitId = typeof payload.visitId === "string" ? payload.visitId : null;
      const orderResult = await tx.order.findUniqueOrThrow({ where: { id: input.orderId } });
      if (!visitId) throw new OrderError("CONFLICT", "接单幂等记录缺少履约实例");
      const visit = await tx.visitV13.findUniqueOrThrow({ where: { id: visitId } });
      const tasks = await tx.taskV13.findMany({ where: { visitId }, orderBy: { sequenceNo: "asc" } });
      return { order: orderResult, visit, tasks };
    }
    if (order.status !== "PROVIDER_PENDING") throw new OrderError("CONFLICT", `当前状态 ${order.status} 不能接单`);
    const contract = order.contracts[0];
    if (!contract?.approvedByOwnerAt) throw new OrderError("CONFLICT", "宠主尚未确认照护协议");
    if (order.priceCents !== null && input.quoteCents !== undefined && order.priceCents !== input.quoteCents) throw new OrderError("CONFLICT", "报价与订单快照不一致");
    if (order.priceCents === null && input.quoteCents === undefined) throw new OrderError("CONFLICT", "服务方接单必须提供报价");
    const updated = await tx.order.updateMany({ where: { id: input.orderId, status: "PROVIDER_PENDING" }, data: { status: "CONFIRMED", sitterId: input.providerUserId, providerConfirmedAt: new Date(), priceCents: order.priceCents ?? input.quoteCents } });
    if (updated.count !== 1) throw new OrderError("CONFLICT", "订单状态已变化，请刷新后重试");
    await tx.careContractV13.update({ where: { id: contract.id }, data: { acceptedByProviderAt: new Date() } });
    const generated = await createVisitAndTasksInTransaction(tx, { orderId: order.id, sitterId: input.providerUserId, contractVersion: contract.version, contractContent: contract.content, idempotencyKey: input.idempotencyKey, actorId: input.providerUserId });
    await tx.orderEventV13.create({ data: { orderId: order.id, eventType: "PROVIDER_ACCEPTED", actorId: input.providerUserId, payload: { providerId: order.providerId, sitterId: input.providerUserId, quoteCents: order.priceCents ?? input.quoteCents, contractVersion: contract.version, visitId: generated.visit.id }, traceId: `tr_${crypto.randomUUID()}`, idempotencyKey: input.idempotencyKey } });
    return { order: await tx.order.findUniqueOrThrow({ where: { id: order.id } }), visit: generated.visit, tasks: generated.tasks };
  });
}

async function canAct(order: { ownerId: string; providerId: string | null }, actorId: string, db: Db) {
  if (order.ownerId === actorId) return { owner: true, provider: false };
  if (order.providerId) {
    const provider = await db.providerProfile.findFirst({ where: { id: order.providerId, userId: actorId, status: "approved" }, select: { id: true } });
    if (provider) return { owner: false, provider: true };
  }
  throw new OrderError("FORBIDDEN", "你无权操作这条订单");
}

function actorMayTransition(current: OrderStatusV13, next: OrderStatusV13, actor: { owner: boolean; provider: boolean }) {
  if (next === "CANCELLED") return actor.owner || actor.provider;
  if (["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(next)) return actor.owner;
  if (["CONFIRMED", "IN_PROGRESS", "SUBMITTED"].includes(next)) return actor.provider;
  return false;
}

export async function transitionOrder(input: { orderId: string; actorId: string; nextStatus: OrderStatusV13; idempotencyKey: string; traceId?: string }, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { id: true, ownerId: true, providerId: true, status: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const actor = await canAct(order, input.actorId, db);
  const prior = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
  if (prior) return db.order.findUniqueOrThrow({ where: { id: input.orderId } });
  if (!ORDER_TRANSITIONS[order.status].includes(input.nextStatus)) throw new OrderError("CONFLICT", `不能从 ${order.status} 变为 ${input.nextStatus}`);
  if (!actorMayTransition(order.status, input.nextStatus, actor)) throw new OrderError("FORBIDDEN", "当前身份不能执行该状态操作");
  if (input.nextStatus === "CONFIRMED") {
    const activeContract = await db.careContractV13.findFirst({ where: { orderId: input.orderId, approvalStatus: "ACTIVE", acceptedByProviderAt: { not: null } }, select: { id: true } });
    if (!activeContract) throw new OrderError("CONFLICT", "需要宠主确认协议并由服务方确认接单后才能确认订单");
  }
  if (input.nextStatus === "IN_PROGRESS") {
    const visit = await db.visitV13.findFirst({ where: { orderId: input.orderId, sitterId: input.actorId }, select: { id: true } });
    if (!visit) throw new OrderError("CONFLICT", "确认订单后才可开始履约");
  }
  const traceId = input.traceId ?? `tr_${crypto.randomUUID()}`;
  return inTransaction(db, async (tx) => {
    const existing = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
    if (existing) return tx.order.findUniqueOrThrow({ where: { id: input.orderId } });
    const updated = await tx.order.updateMany({ where: { id: input.orderId, status: order.status }, data: { status: input.nextStatus, ...(input.nextStatus === "CONFIRMED" ? { providerConfirmedAt: new Date() } : {}) } });
    if (updated.count !== 1) throw new OrderError("CONFLICT", "订单状态已变化，请刷新后重试");
    await tx.orderEventV13.create({ data: { orderId: input.orderId, eventType: `ORDER_STATUS_${input.nextStatus}`, actorId: input.actorId, payload: { from: order.status, to: input.nextStatus }, traceId, idempotencyKey: input.idempotencyKey } });
    // 需求完成（主人验收）后，这次会话自动进入历史会话；下一个需求会开启新的对话。付款只是记账，不再决定会话去向。
    if (input.nextStatus === "COMPLETED") await tx.agentSession.updateMany({ where: { orderId: input.orderId, ownerId: order.ownerId, phase: { not: "ARCHIVED" } }, data: { phase: "ARCHIVED" } });
    return tx.order.findUniqueOrThrow({ where: { id: input.orderId } });
  });
}

export async function appendOrderEvent(input: { orderId: string; actorId?: string; eventType: string; payload?: Prisma.InputJsonValue; idempotencyKey: string; traceId?: string }, db: Db = defaultPrisma) {
  const traceId = input.traceId ?? `tr_${crypto.randomUUID()}`;
  try {
    return await db.orderEventV13.create({ data: { orderId: input.orderId, eventType: input.eventType, actorId: input.actorId, payload: input.payload ?? {}, traceId, idempotencyKey: input.idempotencyKey } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return db.orderEventV13.findUniqueOrThrow({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
    }
    throw error;
  }
}

/** Record the provider's departure without changing the履约 state. Check-in
 * remains the state transition owned by the on-site capture flow. */
export async function markProviderDeparted(input: { orderId: string; providerUserId: string; idempotencyKey: string }, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { id: true, providerId: true, status: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (!order.providerId) throw new OrderError("CONFLICT", "订单尚未绑定服务方");
  if (!(["CONFIRMED", "IN_PROGRESS"] as string[]).includes(order.status)) throw new OrderError("CONFLICT", `当前状态 ${order.status} 不能记录出发`);
  const provider = await db.providerProfile.findFirst({ where: { id: order.providerId, userId: input.providerUserId, status: "approved", isListed: true }, select: { id: true } });
  if (!provider) throw new OrderError("FORBIDDEN", "只有本订单的已审核服务方可以记录出发");
  return appendOrderEvent({ orderId: order.id, actorId: input.providerUserId, eventType: "PROVIDER_DEPARTED", payload: { status: order.status }, idempotencyKey: input.idempotencyKey }, db);
}

export async function createCareContractVersion(input: { orderId: string; actorId: string; content: Prisma.InputJsonValue; requiredEvidence?: Prisma.InputJsonValue; verificationQuestions?: Prisma.InputJsonValue; contractHash: string }, db: Db = defaultPrisma) {
  return inTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { ownerId: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以创建协议版本");
    const latest = await tx.careContractV13.findFirst({ where: { orderId: input.orderId }, orderBy: { version: "desc" }, select: { version: true } });
    return tx.careContractV13.create({ data: { orderId: input.orderId, version: (latest?.version ?? 0) + 1, content: input.content, requiredEvidence: input.requiredEvidence ?? [], verificationQuestions: input.verificationQuestions ?? [], contractHash: input.contractHash } });
  });
}

/** Owner approval makes a contract version immutable and eligible for task generation. */
export async function approveCareContractVersion(contractId: string, actorId: string, db: Db = defaultPrisma) {
  const contract = await db.careContractV13.findUnique({ where: { id: contractId }, include: { order: { select: { ownerId: true } } } });
  if (!contract) throw new OrderError("NOT_FOUND", "协议版本不存在");
  if (contract.order.ownerId !== actorId) throw new OrderError("FORBIDDEN", "只有宠主可以确认协议");
  return inTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${contract.orderId} FOR UPDATE`;
    const current = await tx.careContractV13.findUniqueOrThrow({ where: { id: contractId } });
    if (current.approvalStatus === "ACTIVE" && current.approvedByOwnerAt) return current;
    if (current.approvalStatus !== "DRAFT") throw new OrderError("CONFLICT", "协议版本已经确认，不能覆盖");
    const approvedAt = new Date();
    const approved = await tx.careContractV13.update({ where: { id: contractId }, data: { approvalStatus: "ACTIVE", approvedByOwnerAt: approvedAt } });
    await tx.order.update({ where: { id: contract.orderId }, data: { ownerConfirmedAt: approvedAt } });
    return approved;
  });
}

export async function createVisitTasksForContract(input: { orderId: string; actorId: string; contractVersion: number; idempotencyKey: string; tasks: Array<{ code: string; title: string; instruction: string; requiredEvidence?: Prisma.InputJsonValue; verificationQuestions?: Prisma.InputJsonValue }> }, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { ownerId: true, status: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以生成协议任务");
  const contract = await db.careContractV13.findUnique({ where: { orderId_version: { orderId: input.orderId, version: input.contractVersion } } });
  if (!contract) throw new OrderError("NOT_FOUND", "协议版本不存在");
  if (contract.approvalStatus !== "ACTIVE") throw new OrderError("CONFLICT", "只有已确认的协议版本可以生成任务");
  return inTransaction(db, async (tx) => {
    const prior = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
    if (prior && typeof prior.payload === "object" && prior.payload && "visitId" in prior.payload && typeof prior.payload.visitId === "string") {
      const visit = await tx.visitV13.findUniqueOrThrow({ where: { id: prior.payload.visitId } });
      const tasks = await tx.taskV13.findMany({ where: { visitId: visit.id }, orderBy: { createdAt: "asc" } });
      return { visit, tasks };
    }
    const visit = await tx.visitV13.create({ data: { orderId: input.orderId } });
    const tasks = await Promise.all(input.tasks.map((task) => tx.taskV13.create({ data: { orderId: input.orderId, visitId: visit.id, contractVersion: contract.version, code: task.code, title: task.title, instruction: task.instruction, requiredEvidence: task.requiredEvidence ?? [], verificationQuestions: task.verificationQuestions ?? [] } })));
    await tx.orderEventV13.create({ data: { orderId: input.orderId, eventType: "TASKS_GENERATED", actorId: input.actorId, payload: { visitId: visit.id, taskIds: tasks.map((task) => task.id) }, traceId: `tr_${crypto.randomUUID()}`, idempotencyKey: input.idempotencyKey } });
    return { visit, tasks };
  });
}
