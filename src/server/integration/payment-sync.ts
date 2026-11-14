import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { prisma as defaultPrisma } from "@/server/db";
import { getWechatGatewayClient, WechatGatewayError } from "@/lib/server/wechat-client";
import type { PaymentSnapshot, WechatEventEnvelope } from "@/lib/server/wechat-contracts";
import { PROJECT_ID, CHANNEL_ID } from "@/server/integration/identity-sync";

type Db = typeof defaultPrisma;
const ACTIVE_STATUSES = ["CREATING", "NOTPAY", "PAYING", "UNKNOWN"] as const;
const PAYABLE_ORDER_STATUSES = ["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"] as const;
const TERMINAL_PAYMENT_STATUSES = ["SUCCESS", "CLOSED", "REJECTED"] as const;

export class PaymentSyncError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 409, public readonly retryable = false) { super(message); }
}

function asBigInt(value: string | number | bigint | undefined) {
  if (value === undefined) return undefined;
  try { return BigInt(value); } catch { throw new PaymentSyncError("INVALID_VERSION", "支付版本无效", 400); }
}

function asInt(value: unknown, field: string) {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw new PaymentSyncError("PAYMENT_DATA_INVALID", `${field}无效`, 400);
  return value;
}

function paymentView(row: {
  id: string; projectId: string; requestIdempotencyKey: string; externalPaymentId: string | null;
  businessOrderId: string; amountTotalCents: number; currency: string; status: string; providerVersion: bigint;
  evidenceType: string | null; successTime: Date | null; exceptionCode: string | null;
}, extra: Record<string, unknown> = {}) {
  return {
    id: row.id,
    clientPaymentRef: row.id,
    projectId: row.projectId,
    requestIdempotencyKey: row.requestIdempotencyKey,
    externalPaymentId: row.externalPaymentId,
    businessOrderId: row.businessOrderId,
    amountTotalCents: row.amountTotalCents,
    currency: row.currency,
    status: row.status,
    version: row.providerVersion.toString(10),
    evidenceType: row.evidenceType,
    successTime: row.successTime?.toISOString() ?? null,
    exceptionCode: row.exceptionCode,
    ...extra,
  };
}

async function findPaymentByRef(tx: Db, projectId: string, ref: string) {
  // clientPaymentRef is our UUID. External payment IDs are opaque gateway IDs.
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ref)
    ? await tx.paymentOrder.findUnique({ where: { id: ref } }) : null;
  if (byId && byId.projectId === projectId) return byId;
  return tx.paymentOrder.findUnique({ where: { projectId_externalPaymentId: { projectId, externalPaymentId: ref } } });
}

async function markUnknown(paymentId: string, db: Db) {
  return db.paymentOrder.update({ where: { id: paymentId }, data: { status: "UNKNOWN", exceptionCode: "GATEWAY_TIMEOUT" } });
}

export async function createPayment(input: {
  actorId: string;
  orderId: string;
  idempotencyKey: string;
  subjectRowId?: string;
  channelId?: string;
  returnRouteKey?: string;
  description?: string;
}, db: Db = defaultPrisma) {
  if (!input.idempotencyKey || input.idempotencyKey.length > 128) throw new PaymentSyncError("INVALID_IDEMPOTENCY_KEY", "幂等键无效", 400);
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { id: true, ownerId: true, status: true, priceCents: true, requestRaw: true, paidPaymentId: true } });
  if (!order) throw new PaymentSyncError("NOT_FOUND", "订单不存在", 404);
  if (order.ownerId !== input.actorId) throw new PaymentSyncError("FORBIDDEN", "只有订单宠主可以发起支付", 403);
  if (!PAYABLE_ORDER_STATUSES.includes(order.status as (typeof PAYABLE_ORDER_STATUSES)[number])) throw new PaymentSyncError("ORDER_NOT_PAYABLE", "订单状态不允许支付", 409);
  const amount = asInt(order.priceCents, "订单报价");

  if (input.subjectRowId) {
    const subject = await db.integrationSubject.findUnique({ where: { projectId_id: { projectId: PROJECT_ID, id: input.subjectRowId } }, select: { localUserId: true, state: true } });
    if (!subject || subject.localUserId !== input.actorId || subject.state !== "ACTIVE") throw new PaymentSyncError("FORBIDDEN", "支付身份未绑定当前账号", 403);
  }

  const existing = await db.paymentOrder.findUnique({ where: { projectId_requestIdempotencyKey: { projectId: PROJECT_ID, requestIdempotencyKey: input.idempotencyKey } } });
  if (existing) {
    if (existing.businessOrderId !== order.id || existing.localUserId !== input.actorId || existing.amountTotalCents !== amount) throw new PaymentSyncError("IDEMPOTENCY_CONFLICT", "幂等键已用于另一笔支付", 409);
    return paymentView(existing);
  }
  if (order.paidPaymentId) throw new PaymentSyncError("ORDER_ALREADY_PAID", "该订单已存在已确认的支付", 409);
  const active = await db.paymentOrder.findFirst({ where: { projectId: PROJECT_ID, businessOrderId: order.id, status: { in: [...ACTIVE_STATUSES] } } });
  if (active) throw new PaymentSyncError("ACTIVE_PAYMENT_EXISTS", "该订单已有待确认的支付，请先查询原支付状态", 409);

  const paymentId = randomUUID();
  let row;
  try {
    row = await db.paymentOrder.create({ data: { id: paymentId, projectId: PROJECT_ID, requestIdempotencyKey: input.idempotencyKey, businessOrderId: order.id, localUserId: input.actorId, subjectRowId: input.subjectRowId ?? null, channelId: input.channelId ?? CHANNEL_ID, amountTotalCents: amount, currency: "CNY", status: "CREATING" } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await db.paymentOrder.findUnique({ where: { projectId_requestIdempotencyKey: { projectId: PROJECT_ID, requestIdempotencyKey: input.idempotencyKey } } });
      if (raced) return paymentView(raced);
      const activeRaced = await db.paymentOrder.findFirst({ where: { projectId: PROJECT_ID, businessOrderId: order.id, status: { in: [...ACTIVE_STATUSES] } } });
      if (activeRaced) throw new PaymentSyncError("ACTIVE_PAYMENT_EXISTS", "该订单已有待确认的支付，请先查询原支付状态", 409);
    }
    throw error;
  }

  const gateway = getWechatGatewayClient();
  try {
    const attempt = await gateway.createPayment({ businessOrderId: order.id, clientPaymentRef: paymentId, localUserRef: input.actorId, subjectId: input.subjectRowId, channelId: row.channelId, amountTotalCents: amount, currency: "CNY", description: input.description ?? order.requestRaw ?? "山海同栖照护服务", returnRouteKey: input.returnRouteKey ?? "payment_complete" }, input.idempotencyKey);
    const updated = await db.paymentOrder.update({ where: { id: paymentId }, data: { externalPaymentId: attempt.paymentId, status: attempt.status, providerVersion: asBigInt(attempt.version) ?? 0n } });
    return paymentView(updated, { action: attempt.action, expiresAt: attempt.expiresAt ?? null });
  } catch (error) {
    const retryable = error instanceof WechatGatewayError ? error.retryable : true;
    if (retryable) await markUnknown(paymentId, db);
    else await db.paymentOrder.update({ where: { id: paymentId }, data: { status: "REJECTED", exceptionCode: error instanceof WechatGatewayError ? error.code : "GATEWAY_ERROR" } });
    if (error instanceof WechatGatewayError) throw new PaymentSyncError(error.code, error.message, error.status, error.retryable);
    throw error;
  }
}

export async function getPaymentStatus(input: { actorId: string; paymentId: string }, db: Db = defaultPrisma) {
  const row = await db.paymentOrder.findUnique({ where: { id: input.paymentId } });
  if (!row) throw new PaymentSyncError("NOT_FOUND", "支付记录不存在", 404);
  const order = await db.order.findUnique({ where: { id: row.businessOrderId }, select: { ownerId: true } });
  if (!order || order.ownerId !== input.actorId || row.localUserId !== input.actorId) throw new PaymentSyncError("FORBIDDEN", "无权查看该支付", 403);
  if (row.externalPaymentId && !TERMINAL_PAYMENT_STATUSES.includes(row.status as (typeof TERMINAL_PAYMENT_STATUSES)[number])) {
    try {
      const snapshot = await getWechatGatewayClient().getPayment(row.externalPaymentId);
      await applyPaymentSnapshot({ projectId: PROJECT_ID, eventId: `query-${row.id}-${snapshot.version}`, snapshot, db });
    } catch (error) {
      if (error instanceof WechatGatewayError) throw new PaymentSyncError(error.code, error.message, error.status, error.retryable);
      throw error;
    }
  }
  const latest = await db.paymentOrder.findUniqueOrThrow({ where: { id: row.id } });
  return paymentView(latest);
}

export async function closePayment(input: { actorId: string; paymentId: string; idempotencyKey: string }, db: Db = defaultPrisma) {
  const row = await db.paymentOrder.findUnique({ where: { id: input.paymentId } });
  if (!row) throw new PaymentSyncError("NOT_FOUND", "支付记录不存在", 404);
  const order = await db.order.findUnique({ where: { id: row.businessOrderId }, select: { ownerId: true } });
  if (!order || order.ownerId !== input.actorId || row.localUserId !== input.actorId) throw new PaymentSyncError("FORBIDDEN", "无权关闭该支付", 403);
  if (!row.externalPaymentId) throw new PaymentSyncError("PAYMENT_NOT_READY", "支付尚未取得网关编号", 409);
  const snapshot = await getWechatGatewayClient().closePayment(row.externalPaymentId, input.idempotencyKey);
  await applyPaymentSnapshot({ projectId: PROJECT_ID, eventId: `close-${row.id}-${snapshot.version}`, snapshot, db });
  const latest = await db.paymentOrder.findUniqueOrThrow({ where: { id: row.id } });
  return paymentView(latest);
}

function snapshotEnvelope(snapshot: PaymentSnapshot, eventId: string, projectId: string): WechatEventEnvelope {
  const status = snapshot.status;
  return {
    eventId, schemaVersion: 1, projectId, eventType: status === "SUCCESS" ? "payment.succeeded" : "payment.closed",
    aggregateType: "payment", aggregateId: snapshot.paymentId, aggregateVersion: snapshot.version, occurredAt: snapshot.successTime ?? new Date().toISOString(),
    data: { paymentId: snapshot.paymentId, clientPaymentRef: snapshot.clientPaymentRef, businessOrderId: snapshot.businessOrderId, amountTotalCents: snapshot.amountTotalCents, payerTotalCents: snapshot.payerTotalCents, currency: snapshot.currency, status, successTime: snapshot.successTime, evidenceType: snapshot.evidenceType ?? "WECHAT_QUERY_VERIFIED", externalPaymentId: snapshot.externalPaymentId ?? snapshot.paymentId, mchid: "DEMO", outTradeNo: `P${snapshot.clientPaymentRef.replaceAll("-", "").slice(0, 31)}`, transactionId: snapshot.externalPaymentId ?? snapshot.paymentId },
  };
}

export async function applyPaymentSnapshot(input: { projectId: string; eventId: string; snapshot: PaymentSnapshot; db?: Db }) {
  return applyWechatPaymentEvent(snapshotEnvelope(input.snapshot, input.eventId, input.projectId), input.db ?? defaultPrisma);
}

function paymentData(envelope: WechatEventEnvelope) {
  const data = envelope.data;
  const status = typeof data.status === "string" ? data.status : envelope.eventType === "payment.succeeded" ? "SUCCESS" : "CLOSED";
  if (!["CREATING", "NOTPAY", "PAYING", "UNKNOWN", "SUCCESS", "CLOSED", "REJECTED"].includes(status)) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "支付状态无效", 400);
  const amount = asInt(data.amountTotalCents, "支付金额");
  const currency = data.currency === "CNY" ? "CNY" : undefined;
  if (!currency) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "支付币种无效", 400);
  return { status, amount, currency, clientPaymentRef: typeof data.clientPaymentRef === "string" ? data.clientPaymentRef : undefined, paymentId: typeof data.paymentId === "string" ? data.paymentId : typeof data.externalPaymentId === "string" ? data.externalPaymentId : undefined, businessOrderId: typeof data.businessOrderId === "string" ? data.businessOrderId : undefined, localUserRef: typeof data.localUserRef === "string" ? data.localUserRef : undefined, externalPaymentId: typeof data.externalPaymentId === "string" ? data.externalPaymentId : typeof data.paymentId === "string" ? data.paymentId : undefined, payerTotalCents: typeof data.payerTotalCents === "number" ? data.payerTotalCents : undefined, successTime: typeof data.successTime === "string" ? new Date(data.successTime) : undefined, evidenceType: typeof data.evidenceType === "string" ? data.evidenceType : undefined, mchid: typeof data.mchid === "string" ? data.mchid : undefined, outTradeNo: typeof data.outTradeNo === "string" ? data.outTradeNo : undefined, transactionId: typeof data.transactionId === "string" ? data.transactionId : undefined };
}

export async function applyWechatPaymentEvent(envelope: WechatEventEnvelope, db: Db = defaultPrisma, payloadSha256?: Buffer): Promise<"applied" | "duplicate" | "stale"> {
  if (envelope.projectId !== PROJECT_ID) throw new PaymentSyncError("PROJECT_MISMATCH", "事件项目不匹配", 403);
  if (envelope.eventType !== "payment.succeeded" && envelope.eventType !== "payment.closed") throw new PaymentSyncError("EVENT_TYPE_UNSUPPORTED", "该事件不是支付事件", 400);
  const version = asBigInt(envelope.aggregateVersion);
  if (version === undefined || version < 0n) throw new PaymentSyncError("INVALID_VERSION", "事件版本无效", 400);
  const data = paymentData(envelope);
  if (!data.clientPaymentRef && !data.paymentId) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "事件缺少支付引用", 400);
  const hash = payloadSha256 ?? createHash("sha256").update(JSON.stringify(envelope)).digest();
  try {
    return await db.$transaction(async (tx) => {
    // Serialize deliveries for the same event key before the Inbox read.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wechat:${PROJECT_ID}:${envelope.eventId}`}, 0))`;
    const prior = await tx.webhookInbox.findUnique({ where: { source_projectId_eventId: { source: "wechat", projectId: PROJECT_ID, eventId: envelope.eventId } } });
    if (prior) {
      if (Buffer.compare(Buffer.from(prior.payloadSha256), hash) !== 0) throw new PaymentSyncError("EVENT_ID_CONFLICT", "同一事件编号对应不同内容", 409);
      return "duplicate";
    }
    const payment = await findPaymentByRef(tx as unknown as Db, PROJECT_ID, data.clientPaymentRef ?? data.paymentId!);
    if (!payment) throw new PaymentSyncError("PAYMENT_NOT_FOUND", "本地支付意图不存在", 404);
    if (data.businessOrderId && data.businessOrderId !== payment.businessOrderId) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "业务订单不匹配", 409);
    if (data.localUserRef && data.localUserRef !== payment.localUserId) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "支付用户不匹配", 409);
    if (data.amount !== payment.amountTotalCents || data.currency !== payment.currency) throw new PaymentSyncError("PAYMENT_AMOUNT_MISMATCH", "支付金额或币种不匹配", 409);
    const stale = version < payment.providerVersion || (payment.status === "SUCCESS" && data.status !== "SUCCESS");
    if (stale) {
      await tx.webhookInbox.create({ data: { source: "wechat", projectId: PROJECT_ID, eventId: envelope.eventId, eventType: envelope.eventType, aggregateId: envelope.aggregateId, aggregateVersion: version, payloadSha256: hash, outcome: "IGNORED_STALE" } });
      return "stale";
    }
    const success = data.status === "SUCCESS" || envelope.eventType === "payment.succeeded";
    if (success && (!data.externalPaymentId || !data.mchid || !data.outTradeNo || !data.transactionId || !data.successTime || !data.evidenceType)) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "成功事件缺少可核验支付事实", 400);
    const order = await tx.order.findUnique({ where: { id: payment.businessOrderId }, select: { id: true, ownerId: true, status: true, paidPaymentId: true } });
    if (!order || order.ownerId !== payment.localUserId) throw new PaymentSyncError("PAYMENT_DATA_INVALID", "支付用户与订单不匹配", 409);
    const exception = success && order.status === "CANCELLED" ? "PAID_AFTER_CANCEL" : success && order.paidPaymentId && order.paidPaymentId !== payment.id ? "DUPLICATE_SUCCESS" : null;
    await tx.paymentOrder.update({ where: { id: payment.id }, data: { externalPaymentId: data.externalPaymentId ?? payment.externalPaymentId, status: success ? "SUCCESS" : data.status, payerTotalCents: data.payerTotalCents ?? undefined, providerVersion: version, mchid: data.mchid ?? undefined, outTradeNo: data.outTradeNo ?? undefined, transactionId: data.transactionId ?? undefined, successTime: data.successTime ?? undefined, evidenceType: data.evidenceType ?? undefined, exceptionCode: exception } });
    if (success && !exception) await tx.order.updateMany({ where: { id: order.id, paidPaymentId: null }, data: { paidPaymentId: payment.id } });
    const eventKey = `wechat:${envelope.eventId}`;
    await tx.orderEventV13.upsert({
      where: { orderId_idempotencyKey: { orderId: order.id, idempotencyKey: eventKey } },
      update: {},
      create: { orderId: order.id, eventType: success ? "PAYMENT_SUCCEEDED" : "PAYMENT_CLOSED", actorId: null, payload: envelope.data as Prisma.InputJsonValue, traceId: `tr_${envelope.eventId}`, idempotencyKey: eventKey },
    });
    await tx.webhookInbox.create({ data: { source: "wechat", projectId: PROJECT_ID, eventId: envelope.eventId, eventType: envelope.eventType, aggregateId: envelope.aggregateId, aggregateVersion: version, payloadSha256: hash, outcome: "APPLIED" } });
    if (success) {
      const eventType = exception ? "PAYMENT_EXCEPTION" : "PAYMENT_SUCCEEDED";
      const businessOperationKey = exception ? `payment:${payment.id}:exception:${exception}` : `order:${order.id}:fulfill`;
      await tx.businessOutbox.upsert({
        where: { projectId_businessOperationKey: { projectId: PROJECT_ID, businessOperationKey } },
        update: {},
        create: { id: randomUUID(), projectId: PROJECT_ID, paymentId: payment.id, sourceEventId: envelope.eventId, eventType, businessOperationKey, payload: envelope.data as Prisma.InputJsonValue },
      });
    }
      return "applied";
    });
  } catch (error) {
    // Concurrent delivery can race at the Inbox primary key. Once the first
    // transaction commits, re-reading the same hash makes all retrying
    // deliveries idempotent instead of leaking a Prisma P2002 to the webhook.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const prior = await db.webhookInbox.findUnique({ where: { source_projectId_eventId: { source: "wechat", projectId: PROJECT_ID, eventId: envelope.eventId } } });
      if (prior && Buffer.compare(Buffer.from(prior.payloadSha256), hash) === 0) return prior.outcome === "IGNORED_STALE" ? "stale" : "duplicate";
    }
    throw error;
  }
}

export function eventFromWebhook(input: { eventId: string; projectId: string; eventType: WechatEventEnvelope["eventType"]; aggregateId: string; aggregateVersion: string; occurredAt?: string; data: Record<string, unknown> }): WechatEventEnvelope { return { ...input, schemaVersion: 1, occurredAt: input.occurredAt ?? new Date().toISOString(), aggregateType: "payment" }; }

// Route-friendly aliases keep authorization at the HTTP boundary while the
// domain service remains usable from workers and tests.
export const createPaymentForUser = createPayment;
export const getPaymentForUser = getPaymentStatus;
export const closePaymentForUser = closePayment;
export const processWebhook = applyWechatPaymentEvent;
