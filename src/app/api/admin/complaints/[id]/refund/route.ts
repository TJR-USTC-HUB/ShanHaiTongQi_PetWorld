import { jsonOk, jsonError } from "@/app/api/_utils";
import { requireAdmin, AdminRole } from "@/server/admin/auth";
import { handleComplaintError } from "@/server/complaints-http";
import { executeSimulatedComplaintRefund } from "@/server/orders/refunds";

/**
 * POST /api/admin/complaints/[id]/refund
 *
 * Executes the simulated refund already reserved by a resolved complaint. The
 * request MUST carry an idempotency header; the stable ledger key is derived
 * from the complaint id so a repeat never double-credits the wallet.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin([AdminRole.SUPER, AdminRole.SUPPORT]);
    const { id } = await context.params;
    const idempotencyKey = (request.headers.get("idempotency-key") ?? request.headers.get("Idempotency-Key") ?? "").trim();
    if (!idempotencyKey) {
      return jsonError("INVALID_INPUT", "缺少 Idempotency-Key 请求头", 400);
    }
    const refund = await executeSimulatedComplaintRefund({ complaintId: id, adminId: admin.id, idempotencyKey });
    return jsonOk({ refund });
  } catch (error) {
    return handleComplaintError(error);
  }
}
