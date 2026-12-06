import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser, assertOwner, assertNoIdentityOverride, v5JsonOk, v5JsonError, V5ApiError, careEntrySchema } from "@/lib/auth/guard";

import { runIdempotent } from "@/server/idempotency";
export async function POST(request: Request, { params }: { params: Promise<{ id: string; entryId: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, entryId } = await params;
    await assertOwner(id, user.id);
    const body = await request.json();
    assertNoIdentityOverride(body);
    const data = z.object({ action: z.enum(["CONFIRM", "REJECT", "CORRECT"]), correction: careEntrySchema.partial().optional() }).strict().parse(body);
    if (data.action === "CORRECT" && (!data.correction || Object.keys(data.correction).length === 0)) throw new V5ApiError("VALIDATION_ERROR", "请求参数不正确", 400);
    const result = await runIdempotent({
      userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/pets/${id}/care-entries/${entryId}/review`, body,
      handler: async (db) => {
        const entry = await db.careEntry.findFirst({ where: { id: entryId, petId: id } });
        if (!entry) throw new V5ApiError("ENTRY_NOT_FOUND", "记录不存在", 404);
        const target = data.action === "CORRECT" ? "SUPERSEDED" : data.action === "CONFIRM" ? "CONFIRMED" : "REJECTED";
        if (data.action !== "CORRECT" && entry.reviewStatus === target) return { statusCode: 200, responseBody: entry };
        if (entry.reviewStatus !== "DRAFT" && !(data.action === "CORRECT" && entry.reviewStatus === "CONFIRMED")) throw new V5ApiError("INVALID_STATE", "当前状态不支持此操作，请刷新", 409);
        const changed = await db.careEntry.updateMany({ where: { id: entryId, petId: id, reviewStatus: entry.reviewStatus }, data: { reviewStatus: target, ...(target === "CONFIRMED" ? { confirmedBy: user.id, confirmedAt: new Date() } : {}) } });
        if (!changed.count) throw new V5ApiError("INVALID_STATE", "当前状态不支持此操作，请刷新", 409);
        if (data.action === "CORRECT") {
          const correction = data.correction!;
          const replacement = await db.careEntry.create({ data: { petId: id, type: correction.type ?? entry.type, value: correction.value ?? entry.value, unit: correction.unit ?? entry.unit, note: correction.note ?? entry.note, shareable: correction.shareable ?? entry.shareable, occurredAt: correction.occurredAt ? new Date(correction.occurredAt) : entry.occurredAt, supersedesId: entryId, createdBy: user.id, confirmedBy: user.id, confirmedAt: new Date(), source: "MANUAL", reviewStatus: "CONFIRMED" } });
          return { statusCode: 200, responseBody: replacement };
        }
        return { statusCode: 200, responseBody: await db.careEntry.findUniqueOrThrow({ where: { id: entryId } }) };
      },
    });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
