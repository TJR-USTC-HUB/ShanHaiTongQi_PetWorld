import { Prisma, OrderStatusV13, OrderSource } from "@prisma/client";
import { prisma as defaultPrisma } from "@/server/db";

export class OrderError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT", message: string, public readonly status = code === "FORBIDDEN" ? 403 : code === "NOT_FOUND" ? 404 : 409) { super(message); }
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

type Db = typeof defaultPrisma;

type CreateOrderInput = {
  ownerId: string;
  petId: string;
  source: OrderSource;
  requestId?: string;
  district?: string;
  requestRaw?: string;
  requestParsed?: Prisma.InputJsonValue;
  priceCents?: number;
  pricingSnapshot?: Prisma.InputJsonValue;
  providerId?: string;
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
    requestParsed: input.requestParsed, priceCents: input.priceCents ?? null,
    pricingSnapshot: input.pricingSnapshot, providerId: input.providerId ?? null,
    sourceLockedAt: new Date(), status: "DRAFT",
  } });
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
  const traceId = input.traceId ?? `tr_${crypto.randomUUID()}`;
  return db.$transaction(async (tx) => {
    const existing = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
    if (existing) return tx.order.findUniqueOrThrow({ where: { id: input.orderId } });
    const updated = await tx.order.updateMany({ where: { id: input.orderId, status: order.status }, data: { status: input.nextStatus, ...(input.nextStatus === "CONFIRMED" ? { providerConfirmedAt: new Date() } : {}) } });
    if (updated.count !== 1) throw new OrderError("CONFLICT", "订单状态已变化，请刷新后重试");
    await tx.orderEventV13.create({ data: { orderId: input.orderId, eventType: `ORDER_STATUS_${input.nextStatus}`, actorId: input.actorId, payload: { from: order.status, to: input.nextStatus }, traceId, idempotencyKey: input.idempotencyKey } });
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

export async function createCareContractVersion(input: { orderId: string; actorId: string; content: Prisma.InputJsonValue; requiredEvidence?: Prisma.InputJsonValue; verificationQuestions?: Prisma.InputJsonValue; contractHash: string }, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { ownerId: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以创建协议版本");
  const latest = await db.careContractV13.findFirst({ where: { orderId: input.orderId }, orderBy: { version: "desc" }, select: { version: true } });
  return db.careContractV13.create({ data: { orderId: input.orderId, version: (latest?.version ?? 0) + 1, content: input.content, requiredEvidence: input.requiredEvidence ?? [], verificationQuestions: input.verificationQuestions ?? [], contractHash: input.contractHash } });
}

/** Owner approval makes a contract version immutable and eligible for task generation. */
export async function approveCareContractVersion(contractId: string, actorId: string, db: Db = defaultPrisma) {
  const contract = await db.careContractV13.findUnique({ where: { id: contractId }, include: { order: { select: { ownerId: true } } } });
  if (!contract) throw new OrderError("NOT_FOUND", "协议版本不存在");
  if (contract.order.ownerId !== actorId) throw new OrderError("FORBIDDEN", "只有宠主可以确认协议");
  if (contract.approvalStatus !== "DRAFT") throw new OrderError("CONFLICT", "协议版本已经确认，不能覆盖");
  return db.careContractV13.update({ where: { id: contractId }, data: { approvalStatus: "ACTIVE", approvedByOwnerAt: new Date() } });
}

export async function createVisitTasksForContract(input: { orderId: string; actorId: string; contractVersion: number; idempotencyKey: string; tasks: Array<{ code: string; title: string; instruction: string; requiredEvidence?: Prisma.InputJsonValue; verificationQuestions?: Prisma.InputJsonValue }> }, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { ownerId: true, status: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以生成协议任务");
  const contract = await db.careContractV13.findUnique({ where: { orderId_version: { orderId: input.orderId, version: input.contractVersion } } });
  if (!contract) throw new OrderError("NOT_FOUND", "协议版本不存在");
  if (contract.approvalStatus !== "ACTIVE") throw new OrderError("CONFLICT", "只有已确认的协议版本可以生成任务");
  return db.$transaction(async (tx) => {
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
