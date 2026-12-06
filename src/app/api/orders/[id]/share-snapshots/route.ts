import { randomUUID, createHash } from "node:crypto";
import { requireCurrentUser, assertOrderParticipant, assertNoIdentityOverride, assertActiveOrder, v5JsonOk, v5JsonError, V5ApiError } from "@/lib/auth/guard";

import { runIdempotent } from "@/server/idempotency";
import { buildShareSnapshotPayload, canonicalJson, redactSensitivePayload } from "@/server/privacy/redaction";
import { z } from "zod";
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    const order = await assertOrderParticipant(id, user.id);
    const body = await request.json();
    assertNoIdentityOverride(body);
    z.object({}).strict().parse(body);
    if (order.ownerId !== user.id) throw new V5ApiError("ORDER_FORBIDDEN", "仅主人可管理共享授权", 403);
    assertActiveOrder(order.status);
    const result = await runIdempotent({
      userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/orders/${id}/share-snapshots`, body,
      handler: async (db) => {
        const current = await db.order.findUniqueOrThrow({ where: { id } });
        assertActiveOrder(current.status);
        const pet = await db.pet.findUniqueOrThrow({ where: { id: order.petId } });
        const entries = await db.careEntry.findMany({ where: { petId: pet.id, reviewStatus: "CONFIRMED", shareable: true }, orderBy: { occurredAt: "desc" }, take: 10 });
        const { payload: raw } = buildShareSnapshotPayload(pet, entries);
        const payload = redactSensitivePayload(raw);
        const contentHash = createHash("sha256").update(canonicalJson(payload)).digest("hex");
        await db.shareSnapshot.updateMany({ where: { orderId: id, revokedAt: null }, data: { revokedAt: new Date() } });
        const snapshot = await db.shareSnapshot.create({ data: { petId: pet.id, orderId: id, createdBy: user.id, payload, contentHash } });
        return { statusCode: 201, responseBody: snapshot };
      },
    });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    const order = await assertOrderParticipant(id, user.id);
    if (order.ownerId !== user.id) throw new V5ApiError("ORDER_FORBIDDEN", "仅主人可管理共享授权", 403);
    const result = await runIdempotent({ userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/orders/${id}/share-snapshots:delete`, body: null, handler: async (db) => {
      const result = await db.shareSnapshot.updateMany({ where: { orderId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      return { statusCode: 200, responseBody: { revoked: result.count } };
    } });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
