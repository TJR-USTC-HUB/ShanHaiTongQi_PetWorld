import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";

/**
 * Return the simulated platform-fee records for an order. Billing is a
 * separate fact from payment and is visible only to the order owner, the
 * approved provider attached to the order, or an administrator.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const order = await prisma.order.findUnique({
      where: { id },
      select: { id: true, ownerId: true, providerId: true, source: true, status: true },
    });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    const isOwner = order.ownerId === user.id;
    const isAdmin = user.role === "ADMIN";
    const isProvider = Boolean(order.providerId && await prisma.providerProfile.findFirst({
      where: { id: order.providerId, userId: user.id, status: "approved" },
      select: { id: true },
    }));
    if (!isOwner && !isAdmin && !isProvider) throw new OrderError("FORBIDDEN", "无权查看订单费用");
    const entries = await prisma.billingEntryV13.findMany({
      where: { orderId: id },
      orderBy: { createdAt: "asc" },
    });
    return jsonOk({ orderId: order.id, source: order.source, status: order.status, entries });
  } catch (error) {
    return handleError(error);
  }
}
