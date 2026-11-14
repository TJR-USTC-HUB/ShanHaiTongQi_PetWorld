import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    if (user.role !== "ADMIN") throw new OrderError("FORBIDDEN", "只有管理员可以查看订单时间线");
    const { id } = await context.params;
    const order = await prisma.order.findUnique({ where: { id }, select: { id: true, status: true, eventsV13: { orderBy: { createdAt: "asc" } }, issuesV13: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, status: true, reason: true, severity: true, resubmissionCount: true, createdAt: true, updatedAt: true } }, notificationsV13: { orderBy: { createdAt: "asc" }, select: { id: true, userId: true, issueId: true, type: true, priority: true, message: true, traceId: true, createdAt: true } } } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    return jsonOk({ timeline: order });
  } catch (error) {
    return handleError(error);
  }
}
