import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { listKnowledgeCatalog } from "@/server/knowledge/catalog";
import { createVetCard } from "@/server/knowledge/store";

const REVIEWERS = ["REVIEWER", "SUPER"] as const;

export async function GET(request: Request) {
  try {
    await requireAdmin([...REVIEWERS]);
    const url = new URL(request.url);
    const { cards, catalog } = await listKnowledgeCatalog({
      library: url.searchParams.get("library") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      q: url.searchParams.get("q") ?? undefined,
    });
    return jsonOk({ cards, catalog }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}

const createSchema = z.object({ card: z.record(z.string(), z.unknown()), note: z.string().max(500).optional() });

/** 兽医新写一张卡片（立即生效）。 */
export async function POST(request: Request) {
  try {
    const admin = await requireAdmin([...REVIEWERS]);
    const input = createSchema.parse(await request.json());
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
    return jsonOk({ card: await createVetCard({ reviewer: admin, card: input.card, note: input.note, idempotencyKey }) });
  } catch (error) { return handleError(error); }
}
