import { Prisma, type OrderStatusV13 } from "@prisma/client";
import { prisma as defaultPrisma } from "@/server/db";
import { ORDER_TRANSITIONS, OrderError, appendOrderEvent, transitionOrder } from "./state-machine";
import { getOrderPayment } from "./wallet";
import { recordAdminAction } from "@/server/admin/audit";

type Db = typeof defaultPrisma;

/** Actions offered on GET /api/orders/[id]/actions. */
export type UserOrderAction = "CANCEL_REQUEST" | "CANCEL_APPROVE" | "CANCEL_DECLINE" | "HIDE" | "RESTORE" | "DISCARD_DRAFT";
export type AdminOrderAction = "CANCEL_APPROVE" | "CANCEL_DECLINE";

const USER_ACTIONS: readonly UserOrderAction[] = ["CANCEL_REQUEST", "CANCEL_APPROVE", "CANCEL_DECLINE", "HIDE", "RESTORE", "DISCARD_DRAFT"];
const STATUSES_CANCELABLE_BEFORE_ACCEPTANCE: readonly OrderStatusV13[] = [
  "DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING",
];
const STATUSES_REQUEST_ONLY: readonly OrderStatusV13[] = [
  "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING",
];
const STATUSES_NO_CANCEL: readonly OrderStatusV13[] = ["COMPLETED", "ARCHIVED", "CANCELLED"];
const STATUSES_HIDEABLE: readonly OrderStatusV13[] = ["CANCELLED", "COMPLETED", "ARCHIVED"];
const STATUSES_DRAFT_DISCARDABLE: readonly OrderStatusV13[] = ["DRAFT", "NEEDS_INFO"];

export type CancellationRequestView = {
  id: string;
  requestedById: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "DECLINED";
  decisionReason: string | null;
  decidedById: string | null;
  decidedByType: string | null;
  decidedAt: string | null;
  createdAt: string;
};

export type OrderActionsView = {
  orderId: string;
  status: OrderStatusV13;
  viewer: { id: string; role: "owner" | "provider" };
  hidden: boolean;
  permissions: Record<UserOrderAction, boolean>;
  denials: Partial<Record<UserOrderAction, string>>;
  cancellations: CancellationRequestView[];
};

export type ParticipantRole = "owner" | "provider";

type OrderScope = { id: string; ownerId: string; providerId: string | null; status: OrderStatusV13; priceCents: number | null };

/** Resolve the caller as a participant (owner or provider's user). */
async function resolveParticipant(order: OrderScope, actorId: string, db: Db): Promise<ParticipantRole> {
  if (order.ownerId === actorId) return "owner";
  if (order.providerId) {
    const provider = await db.providerProfile.findFirst({
      where: { id: order.providerId, userId: actorId, status: "approved" },
      select: { id: true },
    });
    if (provider) return "provider";
  }
  throw new OrderError("FORBIDDEN", "你无权操作这条订单");
}

/** Pure predicate deciding whether HIDE should be offered to the viewer. It
 * encodes the money/complaint guards and is tested directly.
 *
 * Guards:
 *  - only CANCELLED/COMPLETED/ARCHIVED can be hidden;
 *  - any open complaint (incl. ANSWERED awaiting owner confirm) blocks;
 *  - a pending refund blocks;
 *  - a pending cancellation blocks;
 *  - a paid order whose refund ledger has not fully settled the paid amount is
 *    blocked, unless an explicit after-sales financial decision closed it;
 *  - a positive-amount order in COMPLETED/ARCHIVED that was never paid blocks
 *    (business closure requires payment for those terminal states);
 *  - a CANCELLED unpaid order is freely hideable. */
export function canHideOrder(input: {
  status: OrderStatusV13;
  hasOpenComplaint: boolean;
  hasPendingRefund: boolean;
  hasPendingCancellation: boolean;
  paid: boolean;
  refundResolved: boolean;
  /** Optional: amount the order asked for. When > 0, COMPLETED/ARCHIVED must be paid. */
  paymentRequired?: number;
  /** Optional: cumulative refunds recorded in the ledger for this order. */
  refundedCents?: number;
  /** Optional: paid amount already settled in the ledger (defaults to 0). */
  paidCents?: number;
  /** Optional: an explicit after-sales financial decision closed the money side. */
  financialDecisionClosed?: boolean;
}): boolean {
  if (!STATUSES_HIDEABLE.includes(input.status)) return false;
  if (input.hasOpenComplaint) return false;
  if (input.hasPendingRefund) return false;
  if (input.hasPendingCancellation) return false;

  const paymentRequired = input.paymentRequired ?? 0;
  const paidCents = input.paidCents ?? 0;
  const refundedCents = input.refundedCents ?? 0;

  // COMPLETED/ARCHIVED with a positive amount must have a real payment.
  if ((input.status === "COMPLETED" || input.status === "ARCHIVED") && !input.paid && paymentRequired > 0) return false;

  if (input.paid) {
    const fullyRefunded = refundedCents >= paidCents && paidCents > 0;
    const settled = input.status === "CANCELLED" && paidCents > 0 ? fullyRefunded || input.financialDecisionClosed === true : fullyRefunded || input.financialDecisionClosed === true || input.refundResolved;
    if (!settled) return false;
  }
  return true;
}

export function canRequestCancellation(status: OrderStatusV13): boolean {
  return STATUSES_CANCELABLE_BEFORE_ACCEPTANCE.includes(status) || STATUSES_REQUEST_ONLY.includes(status);
}

async function loadParticipantOrder(orderId: string, actorId: string, db: Db) {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { id: true, ownerId: true, providerId: true, status: true, priceCents: true },
  });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const role = await resolveParticipant(order, actorId, db);
  return { order, role };
}

function viewOfCancellation(row: {
  id: string; requestedById: string; reason: string; status: string;
  decisionReason: string | null; decidedById: string | null; decidedByType: string | null;
  decidedAt: Date | null; createdAt: Date;
}): CancellationRequestView {
  const status = row.status === "APPROVED" ? "APPROVED" : row.status === "DECLINED" ? "DECLINED" : "PENDING";
  return {
    id: row.id,
    requestedById: row.requestedById,
    reason: row.reason,
    status,
    decisionReason: row.decisionReason,
    decidedById: row.decidedById,
    decidedByType: row.decidedByType,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function computePermissions(input: {
  order: OrderScope;
  role: ParticipantRole;
  actorId: string;
  hidden: boolean;
  db: Db;
}): Promise<{ permissions: Record<UserOrderAction, boolean>; denials: Partial<Record<UserOrderAction, string>> }> {
  const { order, role, actorId, hidden, db } = input;
  const permissions: Record<UserOrderAction, boolean> = {
    CANCEL_REQUEST: false,
    CANCEL_APPROVE: false,
    CANCEL_DECLINE: false,
    HIDE: false,
    RESTORE: false,
    DISCARD_DRAFT: false,
  };
  const denials: Partial<Record<UserOrderAction, string>> = {};

  const pendingCancel = await db.orderCancellationRequest.findFirst({
    where: { orderId: order.id, status: "PENDING" },
    select: { id: true, requestedById: true },
  });

  if (STATUSES_NO_CANCEL.includes(order.status)) {
    denials.CANCEL_REQUEST = "订单已结束，如需退款请走售后投诉流程";
  } else if (pendingCancel) {
    denials.CANCEL_REQUEST = "已有一条取消申请正在等待处理";
  } else if (canRequestCancellation(order.status)) {
    permissions.CANCEL_REQUEST = true;
  } else {
    denials.CANCEL_REQUEST = "当前状态不能申请取消";
  }

  // Only the OTHER participant may decide a pending request.
  if (pendingCancel) {
    if (pendingCancel.requestedById === actorId) {
      denials.CANCEL_APPROVE = "等待对方处理取消申请，你无权审批自己的申请";
      denials.CANCEL_DECLINE = denials.CANCEL_APPROVE;
    } else {
      permissions.CANCEL_APPROVE = true;
      permissions.CANCEL_DECLINE = true;
    }
  } else {
    denials.CANCEL_APPROVE = "当前没有待处理的取消申请";
    denials.CANCEL_DECLINE = denials.CANCEL_APPROVE;
  }

  if (STATUSES_DRAFT_DISCARDABLE.includes(order.status) && role === "owner") {
    permissions.DISCARD_DRAFT = true;
  } else if (STATUSES_DRAFT_DISCARDABLE.includes(order.status)) {
    denials.DISCARD_DRAFT = "只有宠主可以放弃草稿";
  } else {
    denials.DISCARD_DRAFT = "只有草稿可以放弃";
  }

  if (hidden) {
    permissions.RESTORE = true;
    denials.HIDE = "该订单已对你隐藏";
    return { permissions, denials };
  }

  if (!STATUSES_HIDEABLE.includes(order.status)) {
    denials.HIDE = "只有已取消或已结束的订单可以隐藏";
    return { permissions, denials };
  }

  // Status is hideable: check complaint/refund/settlement guards.
  // ANSWERED is not closed until the complainant confirms, so it counts as open.
  const [openComplaints, pendingRefundComplaints, pendingCancelRows, ledger] = await Promise.all([
    db.complaint.count({ where: { orderId: order.id, status: { in: ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT", "ANSWERED"] } } }),
    db.complaint.count({ where: { orderId: order.id, refundState: { in: ["PENDING", "PROCESSING"] } } }),
    db.orderCancellationRequest.count({ where: { orderId: order.id, status: "PENDING" } }),
    db.walletEntry.aggregate({ where: { orderId: order.id, kind: { startsWith: "ORDER_REFUND:" } }, _sum: { amountCents: true } }),
  ]);
  const payment = await getOrderPayment(order.id, db);
  const paidCents = payment.paid ? payment.amountCents : 0;
  const refundedCents = ledger._sum.amountCents ?? 0;
  const fullyRefunded = paidCents > 0 && refundedCents >= paidCents;
  // An explicit after-sales decision (EXPLAIN_ONLY or a completed partial refund) settles retained money.
  const financialDecisionClosed = await hasClosedAfterSalesDecision(order.id, db);
  const refundResolved = order.status === "CANCELLED" && payment.paid ? fullyRefunded || financialDecisionClosed : openComplaints === 0 && pendingRefundComplaints === 0;
  const hideable = canHideOrder({
    status: order.status,
    hasOpenComplaint: openComplaints > 0,
    hasPendingRefund: pendingRefundComplaints > 0,
    hasPendingCancellation: pendingCancelRows > 0,
    paid: payment.paid,
    refundResolved,
    paymentRequired: order.priceCents ?? 0,
    refundedCents,
    paidCents,
    financialDecisionClosed,
  });
  if (hideable) {
    permissions.HIDE = true;
  } else if (openComplaints > 0) {
    denials.HIDE = "订单有尚未结案的售后事项，暂不能隐藏";
  } else if (pendingRefundComplaints > 0) {
    denials.HIDE = "订单有未入账的退款，暂不能隐藏";
  } else if (payment.paid && !refundResolved) {
    denials.HIDE = "订单有未解决的退款或投诉，暂不能隐藏";
  } else {
    denials.HIDE = "订单仍有未解决事项，暂不能隐藏";
  }
  return { permissions, denials };
}

/** GET surface: permissions plus any existing cancellation requests. */
export async function getOrderActions(orderId: string, actorId: string, db: Db = defaultPrisma): Promise<OrderActionsView> {
  const { order, role } = await loadParticipantOrder(orderId, actorId, db);
  const preference = await db.orderViewPreference.findUnique({
    where: { orderId_userId: { orderId: order.id, userId: actorId } },
    select: { hiddenAt: true },
  });
  const hidden = Boolean(preference?.hiddenAt);
  const [rows, computed] = await Promise.all([
    db.orderCancellationRequest.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, requestedById: true, reason: true, status: true, decisionReason: true, decidedById: true, decidedByType: true, decidedAt: true, createdAt: true },
    }),
    computePermissions({ order, role, actorId, hidden, db }),
  ]);
  return {
    orderId: order.id,
    status: order.status,
    viewer: { id: actorId, role },
    hidden,
    permissions: computed.permissions,
    denials: computed.denials,
    cancellations: rows.map(viewOfCancellation),
  };
}

export type ExecuteOrderActionInput = {
  orderId: string;
  actorId: string;
  action: UserOrderAction;
  reason?: string;
  requestId?: string;
  idempotencyKey: string;
};

export type ExecuteAdminOrderActionInput = Omit<ExecuteOrderActionInput, "actorId"> & { adminId: string; ip?: string | null };

/** Discriminated result returned by executeOrderAction. The cancellation field is
 * only present for cancellation modes; visibility fields only for hide/restore. */
export type ExecuteOrderActionResult =
  | { kind: "CANCELLATION"; mode: "IMMEDIATE" | "REQUEST" | "DECIDED"; orderStatus: OrderStatusV13; cancellation: CancellationRequestView }
  | { kind: "DISCARD_DRAFT"; orderStatus: OrderStatusV13 }
  | { kind: "VISIBILITY"; hidden: boolean; alreadyRestored: boolean };

function requireNonEmptyReason(reason: string | undefined, field: string): string {
  const trimmed = (reason ?? "").trim();
  if (trimmed.length === 0) throw new OrderError("CONFLICT", `${field}不能为空`);
  if (trimmed.length > 500) throw new OrderError("CONFLICT", `${field}过长`);
  return trimmed;
}

/** Detect an explicit after-sales financial decision that settles the money
 * side: either the complaint was resolved as EXPLAIN_ONLY with no refund, or a
 * partial refund decision whose refund has actually been executed (DONE). */
async function hasClosedAfterSalesDecision(orderId: string, db: Db): Promise<boolean> {
  const rows = await db.complaint.findMany({
    where: {
      orderId,
      status: "CLOSED",
      OR: [
        { resolutionType: "EXPLAIN_ONLY", refundCents: 0 },
        { refundState: "DONE" },
      ],
    },
    select: { id: true },
    take: 1,
  });
  return rows.length > 0;
}

async function lockOrderRow(tx: Prisma.TransactionClient, orderId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  if (rows.length === 0) throw new OrderError("NOT_FOUND", "订单不存在");
}

async function findIdempotentCancellation(tx: Prisma.TransactionClient, orderId: string, idempotencyKey: string) {
  return tx.orderCancellationRequest.findUnique({
    where: { orderId_idempotencyKey: { orderId, idempotencyKey } },
    include: { order: { select: { status: true } } },
  });
}

/** Pre-acceptance cancellation: status flips to CANCELLED atomically with an ORDER_CANCELLED event. */
async function immediateCancel(input: { orderId: string; actorId: string; reason: string; idempotencyKey: string }, db: Db) {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, status: true, ownerId: true, priceCents: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    const prior = await findIdempotentCancellation(tx, input.orderId, input.idempotencyKey);
    if (prior) {
      if (prior.requestedById !== input.actorId || prior.reason !== input.reason) {
        throw new OrderError("CONFLICT", "幂等键已用于另一取消操作");
      }
      return { orderStatus: order.status, cancellation: viewOfCancellation(prior), mode: "IMMEDIATE" as const };
    }
    if (STATUSES_NO_CANCEL.includes(order.status)) throw new OrderError("CONFLICT", "订单已结束，无法取消");
    if (!canRequestCancellation(order.status)) throw new OrderError("CONFLICT", `当前状态 ${order.status} 不能自助取消`);
    const cancelKey = `in-cancel:${input.idempotencyKey}`;
    await transitionOrder({ orderId: input.orderId, actorId: input.actorId, nextStatus: "CANCELLED", idempotencyKey: cancelKey }, tx as unknown as Db);
    await appendOrderEvent({
      orderId: input.orderId,
      actorId: input.actorId,
      eventType: "ORDER_CANCELLED",
      payload: { reason: input.reason, idempotencyKey: input.idempotencyKey },
      idempotencyKey: `order-cancelled:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    // Archive any attached owner sessions on cancellation.
    await tx.agentSession.updateMany({ where: { orderId: input.orderId, phase: { not: "ARCHIVED" } }, data: { phase: "ARCHIVED" } });
    const request = await tx.orderCancellationRequest.create({
      data: {
        orderId: input.orderId,
        requestedById: input.actorId,
        reason: input.reason,
        status: "APPROVED",
        decisionReason: "接单前自助取消",
        decidedById: input.actorId,
        decidedByType: "PARTICIPANT",
        decidedAt: new Date(),
        idempotencyKey: input.idempotencyKey,
      },
    });
    const finalOrder = await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { status: true } });
    return { orderStatus: finalOrder.status, cancellation: viewOfCancellation(request), mode: "IMMEDIATE" as const };
  });
}

async function createPendingCancellation(input: { orderId: string; actorId: string; reason: string; idempotencyKey: string }, db: Db) {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, status: true, priceCents: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    const prior = await findIdempotentCancellation(tx, input.orderId, input.idempotencyKey);
    if (prior) {
      if (prior.requestedById !== input.actorId || prior.reason !== input.reason) {
        throw new OrderError("CONFLICT", "幂等键已用于另一取消操作");
      }
      return { orderStatus: order.status, cancellation: viewOfCancellation(prior), mode: "REQUEST" as const };
    }
    if (!STATUSES_REQUEST_ONLY.includes(order.status)) throw new OrderError("CONFLICT", `当前状态 ${order.status} 不能发起取消申请`);
    const existing = await tx.orderCancellationRequest.findFirst({ where: { orderId: input.orderId, status: "PENDING" }, select: { id: true } });
    if (existing) throw new OrderError("CONFLICT", "已有取消申请正在等待处理");
    const request = await tx.orderCancellationRequest.create({
      data: { orderId: input.orderId, requestedById: input.actorId, reason: input.reason, idempotencyKey: input.idempotencyKey },
    });
    await appendOrderEvent({
      orderId: input.orderId,
      actorId: input.actorId,
      eventType: "CANCEL_REQUESTED",
      payload: { requestId: request.id, reason: input.reason },
      idempotencyKey: `cancel-requested:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    return { orderStatus: order.status, cancellation: viewOfCancellation(request), mode: "REQUEST" as const };
  });
}

type DecisionOutcome = { orderStatus: OrderStatusV13; cancellation: CancellationRequestView; mode: "DECIDED" };

async function checkStartedWork(db: Db, orderId: string): Promise<boolean> {
  const visit = await db.visitV13.findFirst({ where: { orderId, checkinAt: { not: null } }, select: { id: true } });
  return Boolean(visit);
}

async function decideAsParticipant(input: {
  orderId: string; actorId: string; requestId: string; action: "CANCEL_APPROVE" | "CANCEL_DECLINE"; reason?: string; idempotencyKey: string;
}, db: Db): Promise<DecisionOutcome> {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const request = await tx.orderCancellationRequest.findUnique({ where: { id: input.requestId } });
    if (!request || request.orderId !== input.orderId) throw new OrderError("NOT_FOUND", "取消申请不存在");
    if (request.status !== "PENDING") throw new OrderError("CONFLICT", "该取消申请已处理");
    if (request.requestedById === input.actorId) throw new OrderError("FORBIDDEN", "不能审批自己发起的取消申请");
    // Verify actor is the opposite participant.
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, ownerId: true, providerId: true, status: true, priceCents: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    const isOwner = order.ownerId === input.actorId;
    const isProvider = order.providerId
      ? Boolean(await tx.providerProfile.findFirst({ where: { id: order.providerId, userId: input.actorId, status: "approved" }, select: { id: true } }))
      : false;
    if (!isOwner && !isProvider) throw new OrderError("FORBIDDEN", "你无权处理这条订单的取消申请");
    const requesterIsOwner = request.requestedById === order.ownerId;
    if (isOwner && requesterIsOwner) throw new OrderError("FORBIDDEN", "不能审批自己的申请");
    if (isProvider && !requesterIsOwner) throw new OrderError("FORBIDDEN", "不能审批自己的申请");

    if (input.action === "CANCEL_DECLINE") {
      const reason = requireNonEmptyReason(input.reason, "拒绝理由");
      const updated = await tx.orderCancellationRequest.update({
        where: { id: request.id },
        data: { status: "DECLINED", decisionReason: reason, decidedById: input.actorId, decidedByType: "PARTICIPANT", decidedAt: new Date() },
      });
      await appendOrderEvent({
        orderId: input.orderId, actorId: input.actorId, eventType: "CANCEL_DECLINED",
        payload: { requestId: request.id, reason, actorType: "PARTICIPANT" },
        idempotencyKey: `cancel-declined:${input.idempotencyKey}`,
      }, tx as unknown as Db);
      return { orderStatus: order.status, cancellation: viewOfCancellation(updated), mode: "DECIDED" as const };
    }

    const started = await checkStartedWork(tx as unknown as Db, input.orderId);
    if (started) {
      throw new OrderError("FORBIDDEN", "服务已经开始，无法单方同意取消，请联系客服处理");
    }
    const reason = requireNonEmptyReason(input.reason, "同意理由");
    const fromStatus = order.status;
    const cancelKey = `in-cancel-decide:${input.idempotencyKey}`;
    await transitionOrder({ orderId: input.orderId, actorId: input.actorId, nextStatus: "CANCELLED", idempotencyKey: cancelKey }, tx as unknown as Db);
    await appendOrderEvent({
      orderId: input.orderId, actorId: input.actorId, eventType: "ORDER_CANCELLED",
      payload: { requestId: request.id, reason, from: fromStatus },
      idempotencyKey: `order-cancelled:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    // Archive owner sessions and resolve open operational issues with the cancellation reason.
    await tx.agentSession.updateMany({ where: { orderId: input.orderId, phase: { not: "ARCHIVED" } }, data: { phase: "ARCHIVED" } });
    await tx.issueV13.updateMany({
      where: { orderId: input.orderId, status: { in: ["OPEN", "WAITING_RESUBMISSION", "RECHECKING"] } },
      data: { status: "RESOLVED", reason, resolution: { resolvedBy: "CANCELLATION", reason } },
    });
    const updated = await tx.orderCancellationRequest.update({
      where: { id: request.id },
      data: { status: "APPROVED", decisionReason: reason, decidedById: input.actorId, decidedByType: "PARTICIPANT", decidedAt: new Date() },
    });
    const finalOrder = await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { status: true } });
    return { orderStatus: finalOrder.status, cancellation: viewOfCancellation(updated), mode: "DECIDED" as const };
  });
}

async function decideAsAdmin(input: {
  orderId: string; adminId: string; requestId: string; action: "CANCEL_APPROVE" | "CANCEL_DECLINE"; reason?: string; idempotencyKey: string; ip?: string | null;
}, db: Db): Promise<DecisionOutcome> {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const request = await tx.orderCancellationRequest.findUnique({ where: { id: input.requestId } });
    if (!request || request.orderId !== input.orderId) throw new OrderError("NOT_FOUND", "取消申请不存在");
    if (request.status !== "PENDING") throw new OrderError("CONFLICT", "该取消申请已处理");
    const reason = requireNonEmptyReason(input.reason, "处理理由");
    if (input.action === "CANCEL_DECLINE") {
      const updated = await tx.orderCancellationRequest.update({
        where: { id: request.id },
        data: { status: "DECLINED", decisionReason: reason, decidedById: input.adminId, decidedByType: "ADMIN", decidedAt: new Date() },
      });
      await appendOrderEvent({
        orderId: input.orderId, actorId: input.adminId, eventType: "CANCEL_DECLINED",
        payload: { requestId: request.id, reason, actorType: "ADMIN" },
        idempotencyKey: `admin-cancel-declined:${input.idempotencyKey}`,
      }, tx as unknown as Db);
      await recordAdminAction({ adminId: input.adminId, action: "ORDER_CANCEL_DECLINE", targetType: "ORDER", targetId: input.orderId, detail: { requestId: request.id, reason }, ip: input.ip ?? null }, tx);
      return { orderStatus: (await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { status: true } })).status, cancellation: viewOfCancellation(updated), mode: "DECIDED" as const };
    }
    const order = await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { status: true } });
    if (order.status === "COMPLETED" || order.status === "ARCHIVED") throw new OrderError("CONFLICT", "订单已结束，请联系售后处理");
    if (order.status !== "CANCELLED") {
      if (!ORDER_TRANSITIONS[order.status].includes("CANCELLED")) throw new OrderError("CONFLICT", `当前状态 ${order.status} 不能取消`);
      // Admin drives the transition directly with their own identity; do not impersonate owner.
      const updatedOrder = await tx.order.updateMany({ where: { id: input.orderId, status: order.status }, data: { status: "CANCELLED" } });
      if (updatedOrder.count !== 1) throw new OrderError("CONFLICT", "订单状态已变化，请刷新后重试");
      await tx.orderEventV13.create({
        data: {
          orderId: input.orderId, eventType: "ORDER_STATUS_CANCELLED", actorId: input.adminId,
          payload: { from: order.status, to: "CANCELLED", actorType: "ADMIN" },
          traceId: `tr_${crypto.randomUUID()}`, idempotencyKey: `admin-order-status-cancelled:${input.idempotencyKey}`,
        },
      });
    }
    await appendOrderEvent({
      orderId: input.orderId, actorId: input.adminId, eventType: "ORDER_CANCELLED",
      payload: { requestId: request.id, reason, actorType: "ADMIN" },
      idempotencyKey: `admin-order-cancelled:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    await tx.agentSession.updateMany({ where: { orderId: input.orderId, phase: { not: "ARCHIVED" } }, data: { phase: "ARCHIVED" } });
    await tx.issueV13.updateMany({
      where: { orderId: input.orderId, status: { in: ["OPEN", "WAITING_RESUBMISSION", "RECHECKING"] } },
      data: { status: "RESOLVED", reason, resolution: { resolvedBy: "ADMIN_CANCELLATION", adminId: input.adminId, reason } },
    });
    const updated = await tx.orderCancellationRequest.update({
      where: { id: request.id },
      data: { status: "APPROVED", decisionReason: reason, decidedById: input.adminId, decidedByType: "ADMIN", decidedAt: new Date() },
    });
    await recordAdminAction({ adminId: input.adminId, action: "ORDER_CANCEL_APPROVE", targetType: "ORDER", targetId: input.orderId, detail: { requestId: request.id, reason }, ip: input.ip ?? null }, tx);
    const finalOrder = await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { status: true } });
    return { orderStatus: finalOrder.status, cancellation: viewOfCancellation(updated), mode: "DECIDED" as const };
  });
}

async function hideOrder(input: { orderId: string; actorId: string; idempotencyKey: string }, db: Db) {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, status: true, priceCents: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (!STATUSES_HIDEABLE.includes(order.status)) throw new OrderError("CONFLICT", "只有已取消或已结束的订单可以隐藏");
    const openComplaints = await tx.complaint.count({ where: { orderId: input.orderId, status: { in: ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT", "ANSWERED"] } } });
    const pendingRefund = await tx.complaint.count({ where: { orderId: input.orderId, refundState: { in: ["PENDING", "PROCESSING"] } } });
    const pendingCancel = await tx.orderCancellationRequest.count({ where: { orderId: input.orderId, status: "PENDING" } });
    const ledger = await tx.walletEntry.aggregate({ where: { orderId: input.orderId, kind: { startsWith: "ORDER_REFUND:" } }, _sum: { amountCents: true } });
    const payment = await getOrderPayment(input.orderId, tx as unknown as Db);
    const paidCents = payment.paid ? payment.amountCents : 0;
    const refundedCents = ledger._sum.amountCents ?? 0;
    const fullyRefunded = paidCents > 0 && refundedCents >= paidCents;
    const financialDecisionClosed = await hasClosedAfterSalesDecision(input.orderId, tx as unknown as Db);
    const refundResolved = order.status === "CANCELLED" && payment.paid ? fullyRefunded || financialDecisionClosed : openComplaints === 0 && pendingRefund === 0;
    const hideable = canHideOrder({
      status: order.status,
      hasOpenComplaint: openComplaints > 0,
      hasPendingRefund: pendingRefund > 0,
      hasPendingCancellation: pendingCancel > 0,
      paid: payment.paid,
      refundResolved,
      paymentRequired: order.priceCents ?? 0,
      refundedCents,
      paidCents,
      financialDecisionClosed,
    });
    if (!hideable) {
      if (openComplaints > 0) throw new OrderError("CONFLICT", "订单有尚未结案的售后事项，暂不能隐藏");
      if (pendingRefund > 0) throw new OrderError("CONFLICT", "订单有未入账的退款，暂不能隐藏");
      if (payment.paid && !refundResolved) throw new OrderError("CONFLICT", "订单有未解决的退款或投诉，暂不能隐藏");
      throw new OrderError("CONFLICT", "订单仍有未解决事项，暂不能隐藏");
    }
    const preference = await tx.orderViewPreference.upsert({
      where: { orderId_userId: { orderId: input.orderId, userId: input.actorId } },
      create: { orderId: input.orderId, userId: input.actorId, hiddenAt: new Date() },
      update: { hiddenAt: new Date() },
      select: { hiddenAt: true },
    });
    await appendOrderEvent({
      orderId: input.orderId, actorId: input.actorId, eventType: "ORDER_HIDDEN",
      payload: { at: preference.hiddenAt?.toISOString() ?? null },
      idempotencyKey: `order-hidden:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    return { hidden: true as const };
  });
}

async function restoreOrder(input: { orderId: string; actorId: string; idempotencyKey: string }, db: Db) {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const existing = await tx.orderViewPreference.findUnique({
      where: { orderId_userId: { orderId: input.orderId, userId: input.actorId } },
      select: { hiddenAt: true },
    });
    if (!existing || !existing.hiddenAt) {
      return { hidden: false as const, alreadyRestored: true as const };
    }
    await tx.orderViewPreference.update({
      where: { orderId_userId: { orderId: input.orderId, userId: input.actorId } },
      data: { hiddenAt: null },
    });
    await appendOrderEvent({
      orderId: input.orderId, actorId: input.actorId, eventType: "ORDER_RESTORED",
      payload: {}, idempotencyKey: `order-restored:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    return { hidden: false as const, alreadyRestored: false as const };
  });
}

async function discardDraft(input: { orderId: string; actorId: string; reason: string; idempotencyKey: string }, db: Db) {
  return db.$transaction(async (tx) => {
    await lockOrderRow(tx, input.orderId);
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, ownerId: true, status: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以放弃草稿");
    if (!STATUSES_DRAFT_DISCARDABLE.includes(order.status)) throw new OrderError("CONFLICT", "只有草稿可以放弃");
    const cancelKey = `in-discard:${input.idempotencyKey}`;
    await transitionOrder({ orderId: input.orderId, actorId: input.actorId, nextStatus: "CANCELLED", idempotencyKey: cancelKey }, tx as unknown as Db);
    await appendOrderEvent({
      orderId: input.orderId, actorId: input.actorId, eventType: "DRAFT_DISCARDED",
      payload: { reason: input.reason, from: order.status },
      idempotencyKey: `draft-discarded:${input.idempotencyKey}`,
    }, tx as unknown as Db);
    // Shared pets/addresses are never deleted; only this order is marked cancelled via event.
    return { orderStatus: "CANCELLED" as OrderStatusV13 };
  });
}

export async function executeOrderAction(input: ExecuteOrderActionInput, db: Db = defaultPrisma): Promise<ExecuteOrderActionResult> {
  if (!USER_ACTIONS.includes(input.action)) throw new OrderError("CONFLICT", "不支持的操作");
  if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) throw new OrderError("CONFLICT", "缺少幂等键");
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { id: true, ownerId: true, providerId: true, status: true, priceCents: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  await resolveParticipant(order, input.actorId, db);

  switch (input.action) {
    case "CANCEL_REQUEST": {
      const reason = requireNonEmptyReason(input.reason, "取消理由");
      const base = { orderId: input.orderId, actorId: input.actorId, idempotencyKey: input.idempotencyKey };
      const outcome = STATUSES_CANCELABLE_BEFORE_ACCEPTANCE.includes(order.status)
        ? await immediateCancel({ ...base, reason }, db)
        : await createPendingCancellation({ ...base, reason }, db);
      return {
        kind: "CANCELLATION" as const,
        mode: outcome.mode,
        orderStatus: outcome.orderStatus,
        cancellation: outcome.cancellation,
      };
    }
    case "CANCEL_APPROVE":
    case "CANCEL_DECLINE": {
      if (!input.requestId) throw new OrderError("CONFLICT", "缺少取消申请 ID");
      const outcome = await decideAsParticipant(
        { orderId: input.orderId, actorId: input.actorId, requestId: input.requestId, action: input.action, reason: input.reason, idempotencyKey: input.idempotencyKey },
        db,
      );
      return {
        kind: "CANCELLATION" as const,
        mode: outcome.mode,
        orderStatus: outcome.orderStatus,
        cancellation: outcome.cancellation,
      };
    }
    case "HIDE": {
      const outcome = await hideOrder({ orderId: input.orderId, actorId: input.actorId, idempotencyKey: input.idempotencyKey }, db);
      return { kind: "VISIBILITY" as const, hidden: outcome.hidden, alreadyRestored: false };
    }
    case "RESTORE": {
      const outcome = await restoreOrder({ orderId: input.orderId, actorId: input.actorId, idempotencyKey: input.idempotencyKey }, db);
      return { kind: "VISIBILITY" as const, hidden: outcome.hidden, alreadyRestored: outcome.alreadyRestored };
    }
    case "DISCARD_DRAFT": {
      const reason = (input.reason ?? "宠主放弃草稿").trim().slice(0, 500);
      const outcome = await discardDraft({ orderId: input.orderId, actorId: input.actorId, reason, idempotencyKey: input.idempotencyKey }, db);
      return { kind: "DISCARD_DRAFT" as const, orderStatus: outcome.orderStatus };
    }
  }
  // Exhaustive guard for strict control-flow narrowing.
  throw new OrderError("CONFLICT", "不支持的操作");
}

/** Admin-only path for CANCEL_APPROVE / CANCEL_DECLINE. The admin identity is
 * the real actor; it never impersonates a participant. requireAdmin([SUPER])
 * is enforced at the route boundary. */
export async function executeAdminOrderAction(input: ExecuteAdminOrderActionInput, db: Db = defaultPrisma): Promise<ExecuteOrderActionResult> {
  if (input.action !== "CANCEL_APPROVE" && input.action !== "CANCEL_DECLINE") {
    throw new OrderError("FORBIDDEN", "管理员只能审批取消申请");
  }
  if (!input.requestId) throw new OrderError("CONFLICT", "缺少取消申请 ID");
  if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) throw new OrderError("CONFLICT", "缺少幂等键");
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { id: true } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const outcome = await decideAsAdmin({
    orderId: input.orderId,
    adminId: input.adminId,
    requestId: input.requestId,
    action: input.action,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    ip: input.ip,
  }, db);
  return {
    kind: "CANCELLATION" as const,
    mode: outcome.mode,
    orderStatus: outcome.orderStatus,
    cancellation: outcome.cancellation,
  };
}
