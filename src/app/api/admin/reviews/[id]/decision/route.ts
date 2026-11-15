import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { decideReviewApplication } from "@/server/admin/reviews";

const checklistSchema = z.object({
  profile: z.boolean(), location: z.boolean(), pricing: z.boolean(),
  health: z.boolean(), experience: z.boolean(), history: z.boolean(),
}).strict();
const schema = z.object({
  action: z.enum(["APPROVE", "REQUEST_MORE", "REJECT"]),
  version: z.number().int().min(1),
  checklist: checklistSchema,
  reason: z.string().trim().max(500).optional(),
}).strict();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const input = schema.parse(await request.json());
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) throw new Error("ADMIN_REVIEW_IDEMPOTENCY_KEY_REQUIRED");
    const result = await decideReviewApplication({ ...input, applicationId: (await context.params).id, adminId: admin.id, idempotencyKey });
    return jsonOk(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === "ADMIN_REVIEW_IDEMPOTENCY_KEY_REQUIRED") {
      return (await import("@/app/api/_utils")).jsonError("INVALID_INPUT", "请提供有效的幂等键", 400);
    }
    return handleError(error);
  }
}
