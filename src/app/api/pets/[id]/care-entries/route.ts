import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser, assertOwner, assertNoIdentityOverride, v5JsonOk, v5JsonError, careEntrySchema, careTypeSchema } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { runIdempotent } from "@/server/idempotency";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    await assertOwner(id, user.id);
    const query = z.object({ type: careTypeSchema.optional(), status: z.enum(["DRAFT", "CONFIRMED", "REJECTED", "SUPERSEDED", "EXPIRED"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(Object.fromEntries(new URL(request.url).searchParams));
    const entries = await prisma.careEntry.findMany({ where: { petId: id, type: query.type, reviewStatus: query.status }, orderBy: { occurredAt: "desc" }, take: query.limit });
    return v5JsonOk(entries, traceId);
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
    const data = careEntrySchema.parse(body);
    const result = await runIdempotent({
      userId: user.id, key: request.headers.get("Idempotency-Key"), route: `/pets/${id}/care-entries`, body,
      handler: async (db) => {
        const entry = await db.careEntry.create({ data: { ...data, petId: id, occurredAt: data.occurredAt ? new Date(data.occurredAt) : new Date(), createdBy: user.id, reviewStatus: "CONFIRMED", source: "MANUAL", confirmedBy: user.id, confirmedAt: new Date() } });
        return { statusCode: 201, responseBody: entry };
      },
    });
    return v5JsonOk(result.responseBody, traceId, result.statusCode);
  } catch (error) { return v5JsonError(error, traceId); }
}
