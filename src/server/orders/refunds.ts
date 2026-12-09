import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma as defaultPrisma } from "@/server/db";
import { recordAdminAction } from "@/server/admin/audit";
import { OrderError } from "./state-machine";

/**
 * Simulated complaint refunds.
 *
 * All money here is demo bookkeeping only: the wallet debit/credit rows are
 * WalletEntry records marked `simulated`, and no external payment gateway is
 * ever contacted. A refund is anchored to a Complaint row and is reserved on
 * the Order row itself, so a complaint can never reserve more than the order's
 * actual simulated payment, nor more than the remaining unrefunded balance.
 */

type Db = typeof defaultPrisma;

export const WALLET_KIND_ORDER_PAYMENT = "ORDER_PAYMENT";
export const ORDER_REFUND_KIND_PREFIX = "ORDER_REFUND:";
export const SIMULATED_REFUND_NOTICE = "模拟退款（演示）：只在站内记账，不涉及真实支付";

const MAX_SAFE_CENTS = 2_147_483_647; // Postgres Int upper bound.

/** Ledger kinds of every refund recorded for an order, regardless of complaint. */

const refundKindFor = (complaintId: string) => `${ORDER_REFUND_KIND_PREFIX}${complaintId}`;
const refundIdempotencyKey = (complaintId: string) => `complaint-refund:${complaintId}`;

const yuan = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

function assertCents(value: number, label: string): number {
  if (!Number.isInteger(value)) throw new OrderError("INVALID_INPUT", `${label}必须是整数（分）`);
  if (value < 0) throw new OrderError("INVALID_INPUT", `${label}不能为负数`);
  if (value > MAX_SAFE_CENTS) throw new OrderError("INVALID_INPUT", `${label}超出可记录范围`);
  return value;
}

/**
 * Refund availability for a complaint's order, computed from the actual
 * simulated ORDER_PAYMENT debit plus ledger refunds and pending reservations.
 */
export async function getComplaintRefundAvailability(
  input: { complaintId: string; orderId?: string },
  db: Db = defaultPrisma,
) {
  const complaint = input.orderId
    ? null
    : await db.complaint.findUnique({ where: { id: input.complaintId }, select: { orderId: true, refundCents: true, refundState: true, status: true } });
  const orderId = input.orderId ?? complaint?.orderId;
  if (!orderId) throw new OrderError("NOT_FOUND", "投诉不存在");

  const payment = await db.walletEntry.findUnique({
    where: { orderId_kind: { orderId, kind: WALLET_KIND_ORDER_PAYMENT } },
    select: { amountCents: true },
  });
  const paidCents = payment ? Math.max(0, -payment.amountCents) : 0;

  const [refunded, pending, currentComplaint] = await Promise.all([
    db.walletEntry.aggregate({ where: { orderId, kind: { startsWith: ORDER_REFUND_KIND_PREFIX } }, _sum: { amountCents: true } }),
    db.complaint.aggregate({
      where: { orderId, refundState: "PENDING", NOT: { id: input.complaintId } },
      _sum: { refundCents: true },
    }),
    complaint ? Promise.resolve(complaint) : db.complaint.findUnique({ where: { id: input.complaintId }, select: { refundCents: true, refundState: true, status: true } }),
  ]);

  const refundedCents = refunded._sum.amountCents ?? 0;
  const pendingReservedCents = pending._sum.refundCents ?? 0;
  // The current complaint's own pending reserve is not counted again here.
  const reservableCents = Math.max(0, paidCents - refundedCents - pendingReservedCents);

  return {
    orderId,
    simulated: true as const,
    notice: SIMULATED_REFUND_NOTICE,
    paidCents,
    refundedCents,
    pendingReservedCents,
    reservableCents,
    alreadyRefunded: refundedCents > 0,
    complaintRefundCents: currentComplaint?.refundCents ?? 0,
    complaintRefundState: currentComplaint?.refundState ?? "NONE",
  };
}

export type ComplaintRefundReceipt = {
  complaintId: string;
  orderId: string;
  userId: string;
  refundCents: number;
  walletEntryId: string;
  balanceAfterCents: number;
  simulated: true;
  idempotencyKey: string;
  alreadyRefunded: boolean;
};

/**
 * Execute the simulated refund reserved on a complaint.
 *
 * Preconditions enforced inside the transaction:
 *  - complaint is ANSWERED with refundState PENDING and a positive refundCents;
 *  - the order has a real simulated ORDER_PAYMENT debit;
 *  - ledger refunds + other pending reserves + this refund never exceed paid;
 *  - the Order row is locked before the paid/reserve check and the User row
 *    is locked before the wallet credit.
 *
 * Idempotency: repeat calls with the same complaint return the original
 * receipt even under a different request idempotencyKey. A new request key with
 * a different effective payload is rejected. The actual wallet credit kind is
 * ORDER_REFUND:<complaintId>, and the unique (orderId, kind) constraint makes a
 * double credit impossible.
 */
export async function executeSimulatedComplaintRefund(
  input: { complaintId: string; adminId: string; idempotencyKey: string },
  db: Db = defaultPrisma,
): Promise<ComplaintRefundReceipt> {
  if (!input.idempotencyKey || input.idempotencyKey.length > 128) throw new OrderError("INVALID_INPUT", "缺少请求幂等键");
  const stableKey = refundIdempotencyKey(input.complaintId);

  return db.$transaction(async (tx) => {
    // Match complaint mutations: complaint -> order -> wallet, never the reverse.
    await tx.$queryRaw`SELECT "id" FROM "public"."Complaint" WHERE "id" = ${input.complaintId} FOR UPDATE`;
    const complaint = await tx.complaint.findUnique({ where: { id: input.complaintId } });
    if (!complaint) throw new OrderError("NOT_FOUND", "投诉不存在");

    // Reservations must happen against a locked order row.
    const orderRows = await tx.$queryRaw<Array<{ id: string; ownerId: string }>>`
      SELECT "id", "ownerId" FROM "public"."Order" WHERE "id" = ${complaint.orderId} FOR UPDATE`;
    const order = orderRows[0];
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");

    const existingRefund = await tx.walletEntry.findUnique({
      where: { orderId_kind: { orderId: order.id, kind: refundKindFor(complaint.id) } },
      select: { id: true, amountCents: true, balanceAfterCents: true, userId: true },
    });
    if (existingRefund) {
      if (complaint.refundState !== "DONE") {
        // Recover a crash between credit and state update.
        await tx.complaint.updateMany({ where: { id: complaint.id, refundState: "PENDING" }, data: { refundState: "DONE" } });
      }
      return receiptFrom(complaint.id, order.id, existingRefund, stableKey, true);
    }

    if (complaint.status !== "ANSWERED" && complaint.status !== "CLOSED") throw new OrderError("CONFLICT", "投诉尚未给出结论，不能退款");
    if (complaint.refundState !== "PENDING") throw new OrderError("CONFLICT", "这件投诉没有待执行的退款");
    const refundCents = assertCents(complaint.refundCents, "退款金额");
    if (refundCents <= 0) throw new OrderError("INVALID_INPUT", "退款金额必须大于 0");

    const payment = await tx.walletEntry.findUnique({
      where: { orderId_kind: { orderId: order.id, kind: WALLET_KIND_ORDER_PAYMENT } },
      select: { amountCents: true },
    });
    const paidCents = payment ? Math.max(0, -payment.amountCents) : 0;
    if (paidCents <= 0) throw new OrderError("CONFLICT", "订单没有已确认的模拟支付，不能退款");

    const [refunded, pending] = await Promise.all([
      tx.walletEntry.aggregate({ where: { orderId: order.id, kind: { startsWith: ORDER_REFUND_KIND_PREFIX } }, _sum: { amountCents: true } }),
      tx.complaint.aggregate({
        where: { orderId: order.id, refundState: "PENDING", NOT: { id: complaint.id } },
        _sum: { refundCents: true },
      }),
    ]);
    const refundedCents = refunded._sum.amountCents ?? 0;
    const pendingReservedCents = pending._sum.refundCents ?? 0;
    const reservableCents = paidCents - refundedCents - pendingReservedCents;
    if (refundCents > reservableCents) {
      throw new OrderError("CONFLICT", `退款金额超过订单可退余额：最多 ${yuan(Math.max(0, reservableCents))}`);
    }

    // Lock the recipient's wallet row before crediting.
    const userRows = await tx.$queryRaw<Array<{ walletCents: number }>>`
      SELECT "walletCents" FROM "public"."User" WHERE "id" = ${order.ownerId} FOR UPDATE`;
    const balance = userRows[0]?.walletCents;
    if (balance === undefined) throw new OrderError("NOT_FOUND", "用户不存在");
    const after = assertCents(balance + refundCents, "退款后余额");

    const updated = await tx.complaint.updateMany({
      where: { id: complaint.id, status: "ANSWERED", refundState: "PENDING" },
      data: { refundState: "DONE" },
    });
    if (updated.count !== 1) throw new OrderError("CONFLICT", "退款状态已变化，请刷新后重试");

    await tx.user.update({ where: { id: order.ownerId }, data: { walletCents: after } });
    const entry = await tx.walletEntry.create({
      data: {
        userId: order.ownerId,
        orderId: order.id,
        kind: refundKindFor(complaint.id),
        amountCents: refundCents,
        balanceAfterCents: after,
        idempotencyKey: stableKey,
        simulated: true,
      },
      select: { id: true, amountCents: true, balanceAfterCents: true, userId: true },
    });

    await tx.orderEventV13.create({
      data: {
        orderId: order.id,
        actorId: input.adminId,
        eventType: "COMPLAINT_REFUND_EXECUTED",
        payload: {
          complaintId: complaint.id,
          refundCents,
          balanceAfterCents: after,
          walletEntryId: entry.id,
          simulated: true,
          requestKey: input.idempotencyKey,
        },
        traceId: `tr_${randomUUID()}`,
        idempotencyKey: `complaint-refund-executed:${complaint.id}`,
      },
    });

    await recordAdminAction(
      {
        adminId: input.adminId,
        action: "COMPLAINT_REFUND_EXECUTED",
        targetType: "Complaint",
        targetId: complaint.id,
        detail: { orderId: order.id, refundCents, walletEntryId: entry.id, simulated: true },
      },
      tx as unknown as Db,
    );

    return receiptFrom(complaint.id, order.id, entry, stableKey, false);
  });
}

function receiptFrom(
  complaintId: string,
  orderId: string,
  entry: { id: string; amountCents: number; balanceAfterCents: number; userId: string },
  stableKey: string,
  alreadyRefunded: boolean,
): ComplaintRefundReceipt {
  // ORDER_REFUND credits are positive; a negative stored amount would mean data
  // corruption, so clamp to zero for the display value only.
  const refundCents = Math.max(0, entry.amountCents);
  return {
    complaintId,
    orderId,
    userId: entry.userId,
    refundCents,
    walletEntryId: entry.id,
    balanceAfterCents: entry.balanceAfterCents,
    simulated: true,
    idempotencyKey: stableKey,
    alreadyRefunded,
  };
}

export type { Prisma };
