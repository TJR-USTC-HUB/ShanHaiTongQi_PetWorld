import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { reviewKnowledgeCard } from "@/server/knowledge/store";

const schema = z.object({
  decision: z.enum(["APPROVE", "REVISE", "RETIRE"]),
  card: z.record(z.string(), z.unknown()).optional(),
  note: z.string().max(500).optional(),
});

/** 兽医审核卡片：通过、改写后通过、下线。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id } = await context.params;
    const input = schema.parse(await request.json());
    return jsonOk({ card: await reviewKnowledgeCard({ cardId: id, reviewer: admin, ...input, idempotencyKey: request.headers.get("Idempotency-Key") ?? "" }) });
  } catch (error) { return handleError(error); }
}
