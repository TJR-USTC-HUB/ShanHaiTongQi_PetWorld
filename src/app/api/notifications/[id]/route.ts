import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = await request.json().catch(() => ({})) as { read?: boolean };
    const current = await prisma.notificationV13.findFirst({ where: { id, userId: user.id }, select: { id: true } });
    if (!current) throw new OrderError("NOT_FOUND", "通知不存在");
    return jsonOk({ notification: await prisma.notificationV13.update({ where: { id }, data: { readAt: input.read === false ? null : new Date() } }) });
  } catch (error) { return handleError(error); }
}
