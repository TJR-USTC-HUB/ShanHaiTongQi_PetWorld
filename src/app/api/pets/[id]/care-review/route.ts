import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser, assertOwner, v5JsonOk, v5JsonError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    await assertOwner(id, user.id);
    const { days } = z.object({ days: z.coerce.number().refine((n) => n === 7 || n === 30).default(7) }).parse(Object.fromEntries(new URL(request.url).searchParams));
    const now = new Date();
    const entries = await prisma.careEntry.findMany({ where: { petId: id, reviewStatus: "CONFIRMED", occurredAt: { gte: new Date(now.getTime() - days * 86400000), lte: now } }, orderBy: { occurredAt: "asc" } });
    const counts: Record<string, number> = {};
    for (const entry of entries) counts[entry.type] = (counts[entry.type] ?? 0) + 1;
    const first = await prisma.careEntry.findFirst({ where: { petId: id, reviewStatus: "CONFIRMED", occurredAt: { lte: now } }, orderBy: { occurredAt: "asc" } });
    const total = entries.length;
    const span = first ? (entries.at(-1)?.occurredAt.getTime() ?? first.occurredAt.getTime()) - first.occurredAt.getTime() : 0;
    if (span < 7 * 86400000 || total < 3) return v5JsonOk({ status: "accumulating", message: "数据积累中，继续记录几天就能生成专属回顾", counts, total }, traceId);
    const highlights = Object.entries(counts).map(([type, count]) => `最近${days}天记录 ${type} ${count} 次`);
    return v5JsonOk({ status: "ready", counts, total, highlights }, traceId);
  } catch (error) { return v5JsonError(error, traceId); }
}
