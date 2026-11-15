import { prisma as defaultPrisma } from "@/server/db";
import { appendOrderEvent, OrderError } from "./state-machine";

type Db = typeof defaultPrisma;
export const WALLET_KIND_ORDER_PAYMENT = "ORDER_PAYMENT";
/** 界面与记录统一使用的说明：这是演示用的模拟余额，不是真实资金。 */
export const WALLET_NOTICE = "模拟余额（演示）：只在站内记账，不涉及真实支付";

const yuan = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

export async function getWallet(userId: string, db: Db = defaultPrisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { walletCents: true } });
  if (!user) throw new OrderError("NOT_FOUND", "用户不存在");
  const entries = await db.walletEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, orderId: true, kind: true, amountCents: true, balanceAfterCents: true, createdAt: true } });
  return { balanceCents: user.walletCents, simulated: true as const, notice: WALLET_NOTICE, entries };
}

/** 某笔订单的付款情况；没有记录就是未付款。 */
export async function getOrderPayment(orderId: string, db: Db = defaultPrisma) {
  const entry = await db.walletEntry.findUnique({ where: { orderId_kind: { orderId, kind: WALLET_KIND_ORDER_PAYMENT } }, select: { amountCents: true, balanceAfterCents: true, createdAt: true } });
  return entry
    ? { paid: true as const, simulated: true as const, amountCents: -entry.amountCents, balanceAfterCents: entry.balanceAfterCents, paidAt: entry.createdAt }
    : { paid: false as const, simulated: true as const };
}

/**
 * 主人对已完成的订单付款：从模拟余额扣除订单金额，记一条流水，并把这次会话归入历史（下一个需求开启新会话）。
 * 同一订单只会扣一次（重复点击返回第一次的结果）。
 */
export async function payOrderFromWallet(input: { orderId: string; actorId: string }, db: Db = defaultPrisma) {
  return db.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, ownerId: true, status: true, priceCents: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有订单的主人可以付款");
    const existing = await getOrderPayment(order.id, tx as unknown as Db);
    if (existing.paid) return { ...existing, alreadyPaid: true as const, balanceCents: existing.balanceAfterCents };
    if (order.status !== "COMPLETED") throw new OrderError("CONFLICT", "服务完成并验收后才能付款");
    const amount = order.priceCents ?? 0;
    if (!Number.isInteger(amount) || amount <= 0) throw new OrderError("CONFLICT", "这笔订单没有可支付的金额");
    // 锁住用户行，保证并发点击也不会重复扣款或扣成负数
    const rows = await tx.$queryRaw<Array<{ walletCents: number }>>`SELECT "walletCents" FROM "public"."User" WHERE "id" = ${input.actorId} FOR UPDATE`;
    const balance = rows[0]?.walletCents;
    if (balance === undefined) throw new OrderError("NOT_FOUND", "用户不存在");
    if (balance < amount) throw new OrderError("CONFLICT", `模拟余额不足：当前 ${yuan(balance)}，需要 ${yuan(amount)}`);
    const after = balance - amount;
    await tx.user.update({ where: { id: input.actorId }, data: { walletCents: after } });
    const entry = await tx.walletEntry.create({ data: { userId: input.actorId, orderId: order.id, kind: WALLET_KIND_ORDER_PAYMENT, amountCents: -amount, balanceAfterCents: after, idempotencyKey: `order-payment:${order.id}`, simulated: true } });
    await appendOrderEvent({ orderId: order.id, actorId: input.actorId, eventType: "ORDER_PAID", payload: { amountCents: amount, balanceAfterCents: after, simulated: true, source: "DEMO_WALLET" }, idempotencyKey: `order-paid:${order.id}` }, tx as unknown as Db);
    // 这次会话到此结束：进入历史会话，下一个需求会开启新的会话
    await tx.agentSession.updateMany({ where: { orderId: order.id, ownerId: input.actorId }, data: { phase: "ARCHIVED" } });
    return { paid: true as const, simulated: true as const, amountCents: amount, balanceAfterCents: after, paidAt: entry.createdAt, alreadyPaid: false as const, balanceCents: after };
  });
}
