import { handleError, jsonOk } from "@/app/api/_utils";
import { AuthError, requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { isDemoPassEnabled } from "@/server/demo-runtime";

export async function POST() {
  try {
    if (!(await isDemoPassEnabled())) throw new AuthError("FORBIDDEN", "演示重置仅在演示放行开启时可用");
    const user = await requireCurrentUser();
    if (user.role !== "ADMIN") throw new AuthError("FORBIDDEN", "只有管理员可以重置演示数据");
    const demoUsers = await prisma.user.findMany({ where: { demoKey: { in: ["A", "B", "C"] } }, select: { id: true } });
    const ids = demoUsers.map((item) => item.id);
    const removed = await prisma.order.deleteMany({ where: { OR: [{ ownerId: { in: ids } }, { sitterId: { in: ids } }] } });
    await prisma.agentSession.deleteMany({ where: { ownerId: { in: ids } } });
    return jsonOk({ removedOrders: removed.count });
  } catch (error) {
    return handleError(error);
  }
}
