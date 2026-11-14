import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { expireAgentInteractions } from "@/server/agent/workflow-memory";

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser();
    await expireAgentInteractions(prisma);
    const url = new URL(request.url);
    const orderId = url.searchParams.get("orderId") ?? undefined;
    const interactions = await prisma.agentInteraction.findMany({ where: { actorId: user.id, status: "PENDING", expiresAt: { gt: new Date() }, ...(orderId ? { orderId } : {}) }, orderBy: { createdAt: "asc" }, take: 20 });
    return jsonOk({ interactions });
  } catch (error) { return handleError(error); }
}
