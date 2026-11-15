import { Prisma, OrderSource, OrderStatusV13 } from "@prisma/client";
import { z } from "zod";
import { carePetSnapshotSchema, parsedRequestSchema, type ConversationState } from "@/lib/contracts";
import { generateCareContract } from "@/server/ai/care-contract";
import { getConversationServices } from "@/server/agent/runtime";
import { prisma as defaultPrisma } from "@/server/db";
import {
  acceptOrderByProvider, approveCareContractVersion, calculateDistanceTierQuote, createCareContractVersion,
  createOrder, listCandidateProviders, transitionOrder, appendOrderEvent, OrderError,
} from "@/server/orders/state-machine";

type Db = typeof defaultPrisma;
const parsedKnownSchema = z.record(z.unknown());

function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function petSnapshot(pet: { id: string; name: string; species: string; profile: Prisma.JsonValue }) {
  const profile = record(pet.profile);
  const value = {
    petId: pet.id, name: pet.name, species: pet.species,
    ...(typeof profile.color === "string" ? { color: profile.color } : {}),
    ...(typeof profile.personality === "string" ? { personality: profile.personality } : {}),
    ...(typeof profile.diet === "string" ? { diet: profile.diet } : {}),
    ...(typeof profile.taboos === "string" ? { taboos: profile.taboos } : {}),
    ...(typeof profile.healthNotes === "string" ? { healthNotes: profile.healthNotes } : {}),
    ...(typeof profile.careNotes === "string" ? { careNotes: profile.careNotes } : {}),
    ...(profile.feeding && typeof profile.feeding === "object" && !Array.isArray(profile.feeding) ? { feeding: profile.feeding } : {}),
  };
  return carePetSnapshotSchema.parse(value);
}

function requestFromState(state: ConversationState) {
  if (!state.requestDraft) throw new OrderError("CONFLICT", "请先在对话中确认服务需求");
  const known = parsedKnownSchema.parse(state.requestDraft.known);
  const sourceSpans = state.requestDraft.sourceSpans.map((span) => ({ field: span.field, text: span.text, source: "USER_MESSAGE" as const }));
  return parsedRequestSchema.parse({ requestId: `conversation:${state.conversationId}`, known, missingRequired: state.requestDraft.missingRequired, ownerQuestions: state.requestDraft.ownerQuestions, sourceSpans });
}

function missingForOrder(request: ReturnType<typeof requestFromState>) {
  const known = request.known as Record<string, unknown>;
  // A district is resolved to a controlled centre until the verified address
  // picker is connected; the opaque address reference remains optional here.
  return ["serviceType", "petId", "preferredStart", "budgetCents"].filter((field) => known[field] === undefined);
}

// The dialogue only stores a district reference. Until a verified address
// picker is wired in, matching uses a documented district centre; an unknown
// district deliberately produces no candidates.
const DISTRICT_CENTRES: Record<string, { latitude: number; longitude: number }> = {
  海淀区: { latitude: 39.983, longitude: 116.307 },
  朝阳区: { latitude: 39.93, longitude: 116.45 },
};

async function bindSessionOrder(sessionId: string, ownerId: string, orderId: string, db: Db) {
  const result = await db.agentSession.updateMany({ where: { id: sessionId, ownerId }, data: { orderId } });
  if (result.count !== 1) throw new OrderError("FORBIDDEN", "会话不存在或不属于当前用户");
}

type ProviderProfileForMatching = {
  id: string;
  userId: string | null;
  serviceTypes: string[];
  species: string[];
  districts: string[];
  latitude: number | null;
  longitude: number | null;
  serviceRadiusM: number | null;
};

function serviceLocation(value: unknown): { latitude: number; longitude: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const recordValue = value as Record<string, unknown>;
  const nested = recordValue.serviceLocation;
  const location = nested && typeof nested === "object" && !Array.isArray(nested) ? nested as Record<string, unknown> : recordValue;
  const latitude = typeof location.latitude === "number" ? location.latitude : null;
  const longitude = typeof location.longitude === "number" ? location.longitude : null;
  return latitude !== null && longitude !== null && Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
}

function distanceM(first: { latitude: number; longitude: number }, second: { latitude: number; longitude: number }) {
  const radians = (value: number) => value * Math.PI / 180;
  const latitudeDelta = radians(second.latitude - first.latitude);
  const longitudeDelta = radians(second.longitude - first.longitude);
  const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(first.latitude)) * Math.cos(radians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function providerOffer(order: { ownerId: string; serviceType: string; district: string | null; pet: { species: string }; pricingSnapshot: Prisma.JsonValue | null; requestParsed: Prisma.JsonValue | null }, provider: ProviderProfileForMatching) {
  if (!provider.userId || provider.serviceTypes.length && !provider.serviceTypes.includes(order.serviceType)) return null;
  if (provider.species.length && !provider.species.includes(order.pet.species)) return null;
  if (order.district && provider.districts.length && !provider.districts.includes(order.district)) return null;
  const location = serviceLocation(order.pricingSnapshot) ?? serviceLocation(order.requestParsed);
  if (!location || provider.latitude === null || provider.longitude === null || provider.serviceRadiusM === null) {
    // Older demo orders can lack coordinates. Keep them discoverable after
    // the district/species checks; the exact quote is resolved on acceptance.
    return { distanceM: null, quoteCents: null };
  }
  const distance = Math.round(distanceM(location, { latitude: provider.latitude, longitude: provider.longitude }));
  if (distance > provider.serviceRadiusM) return null;
  return { distanceM: distance, quoteCents: calculateDistanceTierQuote(distance).priceCents };
}

/**
 * Returns the task inbox for one approved sitter. Unassigned PROVIDER_PENDING
 * orders are offers; orders already bound to this profile are the sitter's
 * active/history records. The page consumes this domain result instead of
 * reading another module's tables directly.
 */
export async function listProviderTaskOffers(providerUserId: string, db: Db = defaultPrisma) {
  const profile = await db.providerProfile.findFirst({
    where: { userId: providerUserId },
    select: { id: true, userId: true, status: true, isListed: true, serviceTypes: true, species: true, districts: true, latitude: true, longitude: true, serviceRadiusM: true },
  });
  if (!profile || profile.status !== "approved" || !profile.isListed) return { profile, recommended: [], accepted: [], history: [] };
  const orders = await db.order.findMany({
    where: {
      ownerId: { not: providerUserId },
      OR: [
        { providerId: null, status: "PROVIDER_PENDING" },
        { providerId: profile.id, status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"] } },
        { providerId: profile.id, status: { in: ["COMPLETED", "ARCHIVED"] } },
      ],
    },
    orderBy: { updatedAt: "asc" },
    select: { id: true, ownerId: true, status: true, updatedAt: true, providerId: true, priceCents: true, district: true, serviceType: true, pricingSnapshot: true, requestParsed: true, pet: { select: { name: true, species: true } } },
  });
  const withOffer = orders.flatMap((order) => {
    const offer = providerOffer(order, profile);
    if (!offer) return [];
    return [{ id: order.id, status: order.status, updatedAt: order.updatedAt, providerId: order.providerId, priceCents: order.priceCents ?? offer.quoteCents, distanceM: offer.distanceM, district: order.district, serviceType: order.serviceType, pet: order.pet }];
  });
  return {
    profile,
    recommended: withOffer.filter((order) => order.status === "PROVIDER_PENDING"),
    accepted: withOffer.filter((order) => ["CONFIRMED", "IN_PROGRESS"].includes(order.status)),
    history: withOffer.filter((order) => ["COMPLETED", "ARCHIVED"].includes(order.status)).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 50),
  };
}

export async function createPlatformOrderFromConversation(sessionId: string, ownerId: string, db: Db = defaultPrisma, requestedPetId?: string) {
  const state = await getConversationServices().readConversation(sessionId, ownerId);
  const request = requestFromState(state);
  // A conversation may contain several already-authorized pets. The caller
  // must select one explicitly unless the extractor grounded a single pet or
  // this session just confirmed one new pet. Never silently choose the first.
  const petId = requestedPetId ?? (typeof request.known.petId === "string" ? request.known.petId : state.context.pets.find((pet) => state.petDrafts.some((draft) => draft.confirmedPetId === pet.petId))?.petId ?? (state.context.pets.length === 1 ? state.context.pets[0]?.petId : undefined));
  if (!petId) throw new OrderError("CONFLICT", "请先确认本次服务对应的宠物");
  const pet = await db.pet.findUnique({ where: { id: petId }, select: { id: true, ownerId: true } });
  if (!pet || pet.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只能为自己的宠物建单");
  const district = typeof request.known.district === "string" ? request.known.district : undefined;
  const serviceLocation = district ? DISTRICT_CENTRES[district] : undefined;
  // serviceLocation is an internal, server-resolved pricing fact. Keep it in
  // the pricing snapshot only; the shared parsed-request contract remains
  // limited to its documented fields.
  const known = { ...request.known, petId };
  const missing = missingForOrder({ ...request, known });
  const order = await createOrder({ ownerId, petId, source: OrderSource.PLATFORM_MATCHED, requestId: undefined, district, requestRaw: JSON.stringify(request), requestParsed: { ...request, known } as Prisma.InputJsonValue, pricingSnapshot: serviceLocation ? { serviceLocation } as Prisma.InputJsonValue : undefined, priceCents: typeof request.known.budgetCents === "number" ? request.known.budgetCents : undefined }, db);
  // The V1.3 state machine deliberately requires the information checkpoint
  // before plan review. A complete request therefore takes two idempotent
  // transitions; an incomplete request remains at NEEDS_INFO for the next
  // location/pet confirmation turn.
  let transitioned;
  if (missing.length) {
    transitioned = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `conversation-order:${sessionId}:needs-info` }, db);
  } else {
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `conversation-order:${sessionId}:needs-info` }, db);
    transitioned = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `conversation-order:${sessionId}:plan-review` }, db);
  }
  await bindSessionOrder(sessionId, ownerId, order.id, db);
  return { order: transitioned, missingRequired: missing };
}

export async function getProductOrder(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: { select: { id: true, name: true, species: true, profile: true } }, contracts: { orderBy: { version: "desc" } }, visitsV13: { include: { tasks: { orderBy: { sequenceNo: "asc" }, include: { evidences: true, issues: true, verifications: { orderBy: { version: "desc" } } } } }, orderBy: { createdAt: "asc" } }, eventsV13: { orderBy: { createdAt: "asc" }, select: { id: true, eventType: true, payload: true, createdAt: true } }, reportsV13: { orderBy: { version: "desc" }, take: 1 }, agentSessions: { where: { ownerId: actorId }, select: { id: true } } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const isOwner = order.ownerId === actorId;
  const providerProfile = await db.providerProfile.findFirst({ where: { userId: actorId, status: "approved", isListed: true }, select: { id: true, userId: true, serviceTypes: true, species: true, districts: true, latitude: true, longitude: true, serviceRadiusM: true } });
  const assignedProvider = Boolean(order.providerId && providerProfile?.id === order.providerId);
  const availableProvider = Boolean(providerProfile && order.status === "PROVIDER_PENDING" && (!order.providerId || order.providerId === providerProfile.id) && providerOffer(order, providerProfile));
  const isProvider = assignedProvider || availableProvider;
  if (!isOwner && !isProvider) throw new OrderError("FORBIDDEN", "无权查看该订单");
  const providerHasAccepted = ["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(order.status);
  if (assignedProvider && providerHasAccepted) await db.auditLog.create({ data: { actorId, action: "read_order_address", resourceType: "Order", resourceId: order.id, metadata: { orderId: order.id } } });
  const providerVisits = order.visitsV13.map((visit) => ({ ...visit, tasks: visit.tasks.map((task) => ({ ...task, evidences: task.evidences.map((evidence) => ({ id: evidence.id, evidenceRole: evidence.evidenceRole, sourceState: evidence.sourceState, duplicateFlag: evidence.duplicateFlag, receivedAt: evidence.receivedAt })), verifications: task.verifications.map((verification) => ({ id: verification.id, version: verification.version, fulfillmentState: verification.fulfillmentState, reason: verification.reason, ruleFindings: verification.ruleFindings, createdAt: verification.createdAt })), issues: task.issues.map((issue) => ({ id: issue.id, type: issue.type, status: issue.status, reason: issue.reason, resubmissionCount: issue.resubmissionCount })) })) }));
  const providerView = isProvider ? { ...order, requestRaw: null, requestParsed: null, addressRef: providerHasAccepted ? order.addressRef : null, visitsV13: providerVisits } : order;
  // The approved plan is the task preview a sitter needs before accepting.
  // It contains no owner address, phone, or raw conversation content.
  const visibleContracts = isOwner ? order.contracts : order.contracts.map((contract) => ({ id: contract.id, version: contract.version, approvalStatus: contract.approvalStatus, content: contract.content }));
  return { ...providerView, viewerRole: isOwner ? "owner" as const : "provider" as const, pet: isOwner ? order.pet : { id: order.pet.id, name: order.pet.name, species: order.pet.species }, contracts: visibleContracts, visitsV13: isOwner || order.status !== "DRAFT" ? providerView.visitsV13 : [] };
}

const OWNER_ORDER_GROUPS: Record<"ACTIVE" | "ACCEPTANCE_PENDING" | "COMPLETED" | "CANCELLED", readonly OrderStatusV13[]> = {
  ACTIVE: ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED"],
  ACCEPTANCE_PENDING: ["ACCEPTANCE_PENDING"],
  COMPLETED: ["COMPLETED", "ARCHIVED"],
  CANCELLED: ["CANCELLED"],
};

export type OwnerOrderFilter = keyof typeof OWNER_ORDER_GROUPS | OrderStatusV13;

function ownerOrderStatuses(filter?: OwnerOrderFilter): readonly OrderStatusV13[] | undefined {
  if (!filter) return undefined;
  if (filter in OWNER_ORDER_GROUPS) return OWNER_ORDER_GROUPS[filter as keyof typeof OWNER_ORDER_GROUPS];
  return [filter as OrderStatusV13];
}

/** List only orders owned by the current主人, with a stable page boundary. */
export async function listOwnerOrders(input: { ownerId: string; filter?: OwnerOrderFilter; page: number; pageSize: number }, db: Db = defaultPrisma) {
  const statuses = ownerOrderStatuses(input.filter);
  const where = { ownerId: input.ownerId, ...(statuses ? { status: { in: [...statuses] } } : {}) };
  const [total, orders] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        source: true,
        status: true,
        serviceType: true,
        district: true,
        priceCents: true,
        createdAt: true,
        updatedAt: true,
        providerId: true,
        provider: { select: { businessName: true, type: true } },
        pet: { select: { id: true, name: true, species: true } },
        visitsV13: { select: { plannedStart: true, plannedEnd: true }, orderBy: { createdAt: "asc" }, take: 1 },
        reportsV13: { select: { id: true, status: true }, orderBy: { version: "desc" }, take: 1 },
      },
    }),
  ]);
  return { orders, pagination: { page: input.page, pageSize: input.pageSize, total, pageCount: Math.max(1, Math.ceil(total / input.pageSize)) } };
}

export async function rateProductOrder(input: { orderId: string; actorId: string; kind: "plan" | "service"; score: number; sessionId?: string }, db: Db = defaultPrisma) {
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) throw new OrderError("CONFLICT", "评分必须是 1 到 5 分");
  const order = await db.order.findUnique({ where: { id: input.orderId }, include: { contracts: { orderBy: { version: "desc" }, take: 1 } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以评分");
  if (input.kind === "service" && order.status !== "COMPLETED") throw new OrderError("CONFLICT", "服务完成后才能评分");
  const contract = order.contracts[0];
  if (input.kind === "plan") {
    if (!contract?.approvedByOwnerAt || !input.sessionId) throw new OrderError("CONFLICT", "需要已确认协议和对应会话才能评分");
    const session = await db.agentSession.findFirst({ where: { id: input.sessionId, ownerId: input.actorId, orderId: input.orderId }, select: { id: true } });
    if (!session) throw new OrderError("FORBIDDEN", "会话不属于本订单");
  }
  const event = await appendOrderEvent({ orderId: input.orderId, actorId: input.actorId, eventType: input.kind === "plan" ? "PLAN_RATED" : "SERVICE_RATED", payload: { score: input.score, sessionId: input.sessionId ?? null, contractVersion: contract?.version ?? null }, idempotencyKey: `rating:${input.kind}:${input.actorId}` }, db);
  return { id: event.id, kind: input.kind, score: input.score };
}

export async function draftProductContract(orderId: string, ownerId: string, db: Db = defaultPrisma, ownerEdits?: string) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: { select: { id: true, name: true, species: true, profile: true } }, contracts: { orderBy: { version: "desc" }, take: 1 } } });
  if (!order || order.ownerId !== ownerId) throw new OrderError(order ? "FORBIDDEN" : "NOT_FOUND", order ? "只有宠主可以生成协议草案" : "订单不存在");
  if (!["DRAFT", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) throw new OrderError("CONFLICT", "当前订单阶段不能生成协议草案");
  const existingKnown = record(record(order.requestParsed).known);
  const existingRequirements = Array.isArray(existingKnown.specialRequirements) ? existingKnown.specialRequirements.filter((item): item is string => typeof item === "string") : [];
  const known = ownerEdits?.trim() ? { ...existingKnown, specialRequirements: [...existingRequirements, ownerEdits.trim()] } : existingKnown;
  const sourceSpans = Array.isArray(record(order.requestParsed).sourceSpans) ? record(order.requestParsed).sourceSpans as Array<{ field: string; text: string; source: "owner_message" | "pet_profile" | "provider_offer" | "USER_MESSAGE" }> : [];
  const parsed = parsedRequestSchema.parse({ ...record(order.requestParsed), requestId: order.requestId ?? `order:${order.id}`, known, missingRequired: [], ownerQuestions: [], sourceSpans: [...sourceSpans, ...(ownerEdits?.trim() ? [{ field: "specialRequirements", text: ownerEdits.trim(), source: "owner_message" as const }] : [])] });
  const input = { order: { orderId: order.id, source: order.source, ownerId: order.ownerId, petId: order.petId, ...(order.providerId ? { providerId: order.providerId } : {}), status: order.status, ...(order.district ? { district: order.district } : {}), serviceType: "CAT_HOME_VISIT" as const, ...(order.contracts[0] ? { contractVersion: order.contracts[0].version } : {}) }, nextVersion: (order.contracts[0]?.version ?? 0) + 1, pet: petSnapshot(order.pet), request: parsed, taskPreferences: [], historyOmissions: [] };
  const result = await generateCareContract(input, undefined, { previousDraft: order.contracts[0]?.content, ownerEdits });
  const saved = await createCareContractVersion({ orderId, actorId: ownerId, content: result.draft as unknown as Prisma.InputJsonValue, requiredEvidence: result.draft.tasks.map((task) => task.requiredEvidence), verificationQuestions: result.draft.tasks.flatMap((task) => task.verificationQuestions ?? []), contractHash: result.draft.contentHash }, db);
  return { contract: saved, draft: result.draft, mode: result.mode, fallbackReason: result.fallbackReason };
}

export async function approveProductContract(contractId: string, ownerId: string, db: Db = defaultPrisma) {
  const contract = await approveCareContractVersion(contractId, ownerId, db);
  const current = await db.order.findUnique({ where: { id: contract.orderId }, select: { status: true } });
  if (!current) throw new OrderError("NOT_FOUND", "订单不存在");
  if (current.status === "DRAFT") {
    await transitionOrder({ orderId: contract.orderId, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `contract-approved:${contract.id}:needs-info` }, db);
    await transitionOrder({ orderId: contract.orderId, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `contract-approved:${contract.id}:plan-review` }, db);
  }
  const order = await transitionOrder({ orderId: contract.orderId, actorId: ownerId, nextStatus: "PROVIDER_PENDING", idempotencyKey: `contract-approved:${contract.id}:provider-pending` }, db);
  return { contract, order };
}

export async function selectProductProvider(orderId: string, ownerId: string, providerId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: { select: { species: true } } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有宠主可以选择服务方");
  if (order.status !== "PROVIDER_PENDING") throw new OrderError("CONFLICT", "当前订单阶段不能选择服务方");
  const candidates = await listCandidateProviders(orderId, ownerId, db);
  const candidate = candidates.find((item) => item.providerId === providerId);
  if (!candidate) throw new OrderError("CONFLICT", "该服务方不在本次可接单范围内");
  const quote = calculateDistanceTierQuote(candidate.distanceM);
  const known = record(record(order.requestParsed).known);
  if (typeof known.budgetCents === "number" && quote.priceCents > known.budgetCents) throw new OrderError("CONFLICT", "服务方报价高于主人预算，请重新确认价格");
  const provider = await db.providerProfile.findUnique({ where: { id: providerId }, select: { userId: true } });
  if (!provider?.userId) throw new OrderError("FORBIDDEN", "该服务方没有在线接单账号");
  return db.order.update({ where: { id: orderId }, data: { providerId, sitterId: provider.userId, priceCents: quote.priceCents, pricingSnapshot: { ...(record(order.pricingSnapshot)), distanceM: candidate.distanceM, serviceRadiusM: candidate.serviceRadiusM, quoteCents: quote.priceCents, tierMaxDistanceM: quote.tierMaxDistanceM } } });
}

export async function providerAcceptProductOrder(orderId: string, providerUserId: string, db: Db = defaultPrisma, quoteCents?: number) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: { select: { species: true } }, contracts: { where: { approvalStatus: "ACTIVE" }, orderBy: { version: "desc" }, take: 1 } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.status !== "PROVIDER_PENDING") throw new OrderError("CONFLICT", "当前订单阶段不能接单");
  const profile = await db.providerProfile.findFirst({ where: { userId: providerUserId, status: "approved", isListed: true }, select: { id: true, userId: true, serviceTypes: true, species: true, districts: true, latitude: true, longitude: true, serviceRadiusM: true } });
  if (!profile || (order.providerId && order.providerId !== profile.id)) throw new OrderError("FORBIDDEN", "只有符合条件的已审核服务方可以接单");
  const offer = providerOffer(order, profile);
  if (!offer) throw new OrderError("CONFLICT", "该任务不在你的服务范围内");
  if (typeof record(record(order.requestParsed).known).budgetCents === "number" && offer.quoteCents !== null && offer.quoteCents > Number(record(record(order.requestParsed).known).budgetCents)) throw new OrderError("CONFLICT", "报价高于主人预算，暂时不能接单");
  const contract = order.contracts[0];
  if (!contract) throw new OrderError("CONFLICT", "主人尚未确认协议");
  const acceptedQuote = offer.quoteCents ?? order.priceCents ?? quoteCents;
  if (!order.providerId) {
    const bound = await db.order.updateMany({ where: { id: order.id, status: "PROVIDER_PENDING", providerId: null }, data: { providerId: profile.id, sitterId: providerUserId, ...(acceptedQuote === undefined ? {} : { priceCents: acceptedQuote }), ...(offer.distanceM === null ? {} : { pricingSnapshot: { ...record(order.pricingSnapshot), distanceM: offer.distanceM, quoteCents: acceptedQuote } as Prisma.InputJsonValue }) } });
    if (bound.count !== 1) throw new OrderError("CONFLICT", "任务刚刚被其他服务方接取，请刷新任务列表");
  }
  return acceptOrderByProvider({ orderId, providerUserId, quoteCents: acceptedQuote, idempotencyKey: `provider-accept:${orderId}` }, db);
}

export async function createMerchantOrder(input: { merchantUserId: string; ownerId: string; petId: string; providerId: string; district?: string; requestRaw?: string; requestParsed?: Prisma.InputJsonValue }, db: Db = defaultPrisma) {
  if (input.merchantUserId === input.ownerId) throw new OrderError("FORBIDDEN", "商家不能代替宠主成为自有单的责任主体");
  const provider = await db.providerProfile.findFirst({ where: { id: input.providerId, userId: input.merchantUserId, type: "business", status: "approved", isListed: true }, select: { id: true } });
  if (!provider) throw new OrderError("FORBIDDEN", "只有绑定商家账号可以创建自有单");
  const districtCentre = input.district === "海淀区" ? { latitude: 39.983, longitude: 116.307 } : input.district === "朝阳区" ? { latitude: 39.93, longitude: 116.45 } : undefined;
  return createOrder({ ownerId: input.ownerId, petId: input.petId, providerId: input.providerId, district: input.district, requestRaw: input.requestRaw, requestParsed: input.requestParsed, pricingSnapshot: districtCentre ? { serviceLocation: districtCentre } : undefined, source: OrderSource.MERCHANT_OWNED }, db);
}
