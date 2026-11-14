import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
export async function GET() { try { const user = await requireCurrentUser(); return jsonOk({ notifications: await prisma.notificationV13.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 100 }) }); } catch (error) { return handleError(error); } }
