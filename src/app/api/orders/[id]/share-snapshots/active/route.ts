import { randomUUID } from "node:crypto";
import { requireCurrentUser, assertOrderParticipant, assertActiveOrder, v5JsonOk, v5JsonError, V5ApiError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";

import { redactSensitivePayload } from "@/server/privacy/redaction";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    const order = await assertOrderParticipant(id, user.id);
    assertActiveOrder(order.status);
    const snapshot = await prisma.shareSnapshot.findFirst({ where: { orderId: id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: { createdAt: "desc" } });
    if (!snapshot) throw new V5ApiError("SNAPSHOT_NOT_FOUND", "暂无有效授权快照", 404);
    return v5JsonOk({ ...snapshot, payload: redactSensitivePayload(snapshot.payload) }, traceId);
  } catch (error) { return v5JsonError(error, traceId); }
}
