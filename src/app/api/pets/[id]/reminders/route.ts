import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser, assertOwner, assertNoIdentityOverride, v5JsonOk, v5JsonError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { runIdempotent } from "@/server/idempotency";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    await assertOwner(id, user.id);
    return v5JsonOk(await prisma.reminder.findMany({ where: { petId: id }, orderBy: { dueAt: "asc" } }), traceId);
  } catch (error) { return v5JsonError(error, traceId); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    await assertOwner(id, user.id);
    const body = await request.json();
    assertNoIdentityOverride(body);
    const data = z.object({ title: z.string().trim().min(1).max(200), dueAt: z.string().datetime({ offset: true }) }).strict().parse(body);
    const result = await runIdempotent({
      userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/pets/${id}/reminders`, body,
      handler: async (db) => {
        return { statusCode: 201, responseBody: await db.reminder.create({ data: { petId: id, title: data.title, dueAt: new Date(data.dueAt), status: "pending" } }) };
      },
    });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
