import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); if (user.role !== "ADMIN") throw new OrderError("FORBIDDEN", "只有管理员可以处理工单"); const { id } = await context.params; return jsonOk({ issue: await prisma.issueV13.update({ where: { id }, data: { status: "RESOLVED", assignedTo: user.id, resolution: { resolvedBy: user.id } } }) }); } catch (error) { return handleError(error); } }
