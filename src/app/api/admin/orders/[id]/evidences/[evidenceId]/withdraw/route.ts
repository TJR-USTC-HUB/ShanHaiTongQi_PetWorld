import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { withdrawEvidenceForAdmin } from "@/server/orders/fulfillment";

const bodySchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

type Context = { params: Promise<{ id: string; evidenceId: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER", "SUPPORT"]);
    const { id, evidenceId } = await context.params;
    const requestKey = request.headers.get("idempotency-key")?.trim();
    if (!requestKey) throw new V5ApiError("INVALID_INPUT", "缺少撤回材料的请求幂等编号", 400);
    const body = bodySchema.parse(await request.json());
    const result = await withdrawEvidenceForAdmin({
      orderId: id,
      evidenceId,
      adminId: admin.id,
      reason: body.reason,
      requestKey,
    });
    return jsonOk(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return handleError(error);
  }
}
