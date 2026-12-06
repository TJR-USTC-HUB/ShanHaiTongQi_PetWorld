import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser, assertOwner, assertNoIdentityOverride, v5JsonOk, v5JsonError, V5ApiError } from "@/lib/auth/guard";

import { runIdempotent } from "@/server/idempotency";
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; reminderId: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, reminderId } = await params;
    await assertOwner(id, user.id);
    const body = await request.json();
    assertNoIdentityOverride(body);
    const data = z.object({ action: z.enum(["DONE", "SKIP", "SNOOZE", "PAUSE"]), dueAt: z.string().datetime({ offset: true }).optional() }).strict().parse(body);
    if (data.action === "SNOOZE" && (!data.dueAt || new Date(data.dueAt) <= new Date())) throw new V5ApiError("VALIDATION_ERROR", "请求参数不正确", 400);
    const result = await runIdempotent({
      userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/pets/${id}/reminders/${reminderId}`, body,
      handler: async (db) => {
        const reminder = await db.reminder.findFirst({ where: { id: reminderId, petId: id } });
        if (!reminder) throw new V5ApiError("REMINDER_NOT_FOUND", "提醒不存在", 404);
        const status = { DONE: "done", SKIP: "skipped", SNOOZE: "pending", PAUSE: "paused" }[data.action];
        if (["done", "skipped"].includes(reminder.status) && reminder.status !== status) throw new V5ApiError("INVALID_STATE", "当前状态不支持此操作，请刷新", 409);
        const changed = await db.reminder.updateMany({ where: { id: reminderId, petId: id, status: reminder.status }, data: { status, completedAt: data.action === "DONE" ? reminder.completedAt ?? new Date() : null, ...(data.action === "SNOOZE" ? { dueAt: new Date(data.dueAt!) } : {}) } });
        if (!changed.count) throw new V5ApiError("INVALID_STATE", "当前状态不支持此操作，请刷新", 409);
        return { statusCode: 200, responseBody: await db.reminder.findUniqueOrThrow({ where: { id: reminderId } }) };
      },
    });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
