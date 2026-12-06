import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser, assertOwner, assertNoIdentityOverride, v5JsonOk, v5JsonError, V5ApiError } from "@/lib/auth/guard";
import { runIdempotent } from "@/server/idempotency";
import { Prisma } from "@prisma/client";
const jsonValue: z.ZodType<Prisma.JsonValue> = z.lazy(() => z.union([z.string(), z.number().finite(), z.boolean(), z.null(), z.array(jsonValue), z.record(jsonValue)]));

export async function POST(request: Request, { params }: { params: Promise<{ id: string; conflictId: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, conflictId } = await params;
    await assertOwner(id, user.id);
    const body = await request.json();
    assertNoIdentityOverride(body);
    const data = z.object({ action: z.enum(["ADOPT", "MODIFY", "DISMISS"]), value: jsonValue.optional() }).strict().parse(body);
    if (data.action === "MODIFY" && data.value === undefined) throw new V5ApiError("VALIDATION_ERROR", "请求参数不正确", 400);
    const result = await runIdempotent({
      userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/pets/${id}/conflicts/${conflictId}/resolve`, body,
      handler: async (db) => {
        const conflict = await db.conflictInbox.findFirst({ where: { id: conflictId, petId: id } });
        if (!conflict) throw new V5ApiError("CONFLICT_NOT_FOUND", "冲突不存在", 404);
        const status = { ADOPT: "ADOPTED", MODIFY: "MODIFIED", DISMISS: "DISMISSED" }[data.action] as "ADOPTED" | "MODIFIED" | "DISMISSED";
        if (conflict.status === status) return { statusCode: 200, responseBody: conflict };
        if (conflict.status !== "OPEN") throw new V5ApiError("INVALID_STATE", "当前状态不支持此操作，请刷新", 409);
        const changed = await db.conflictInbox.updateMany({ where: { id: conflictId, petId: id, status: "OPEN" }, data: { status, resolvedBy: user.id, resolvedAt: new Date(), ...(data.action === "MODIFY" ? { proposedValue: data.value === null ? Prisma.JsonNull : data.value as Prisma.InputJsonValue } : {}) } });
        if (!changed.count) throw new V5ApiError("INVALID_STATE", "当前状态不支持此操作，请刷新", 409);
        if (data.action !== "DISMISS") {
          if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(conflict.fieldKey) || ["__proto__", "constructor", "prototype", "ownerId", "userId", "createdBy"].includes(conflict.fieldKey)) throw new V5ApiError("VALIDATION_ERROR", "请求参数不正确", 400);
          const pet = await db.pet.update({ where: { id }, data: { profileVersion: { increment: 1 } } });
          const profile = pet.profile && typeof pet.profile === "object" && !Array.isArray(pet.profile) ? pet.profile : {};
          await db.pet.update({ where: { id }, data: { profile: { ...profile, [conflict.fieldKey]: data.action === "ADOPT" ? conflict.proposedValue : data.value! } as Prisma.InputJsonObject } });
        }
        return { statusCode: 200, responseBody: await db.conflictInbox.findUniqueOrThrow({ where: { id: conflictId } }) };
      },
    });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
