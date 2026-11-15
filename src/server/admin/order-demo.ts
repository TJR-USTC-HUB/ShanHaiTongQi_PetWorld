import { OrderStatusV13, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { recordAdminAction } from "./audit";
import { isDemoSuper } from "./demo";

export type DemoOrderStatus = OrderStatusV13 | "ACTUAL";

export class DemoOrderError extends Error {
  constructor(public readonly code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT", message: string, public readonly status: number) { super(message); }
}

async function assertDemoAdmin(adminId: string) {
  if (!await isDemoSuper(adminId)) throw new DemoOrderError("FORBIDDEN", "仅演示模式的超级管理员可记录模拟订单状态", 403);
}

export async function readDemoOrderStatus(orderId: string, adminId: string) {
  await assertDemoAdmin(adminId);
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) throw new DemoOrderError("NOT_FOUND", "订单不存在", 404);
  const latest = await prisma.adminActionLog.findFirst({
    where: { targetType: "ORDER_DEMO_STATUS", targetId: orderId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, detail: true, createdAt: true },
  });
  const detail = latest?.detail as { status?: DemoOrderStatus } | undefined;
  return { status: detail?.status ?? "ACTUAL", updatedAt: latest?.createdAt ?? null };
}

export async function setDemoOrderStatus(input: { orderId: string; adminId: string; status: DemoOrderStatus; idempotencyKey: string }) {
  await assertDemoAdmin(input.adminId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`order-demo:${input.orderId}`}))`;
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true } });
    if (!order) throw new DemoOrderError("NOT_FOUND", "订单不存在", 404);
    const prior = await tx.adminActionLog.findFirst({ where: { targetType: "ORDER_DEMO_STATUS", targetId: input.orderId, detail: { path: ["idempotencyKey"], equals: input.idempotencyKey } } });
    if (prior) {
      const previousStatus = (prior.detail as { status: DemoOrderStatus }).status;
      if (previousStatus !== input.status) throw new DemoOrderError("CONFLICT", "幂等键已用于其他演示状态", 409);
      return { status: previousStatus, updatedAt: prior.createdAt, replayed: true };
    }
    const log = await recordAdminAction({ adminId: input.adminId, action: "ORDER_DEMO_STATUS", targetType: "ORDER_DEMO_STATUS", targetId: input.orderId,
      detail: { status: input.status, idempotencyKey: input.idempotencyKey, simulated: true } as Prisma.InputJsonValue }, tx);
    return { status: input.status, updatedAt: log.createdAt, replayed: false };
  });
}
