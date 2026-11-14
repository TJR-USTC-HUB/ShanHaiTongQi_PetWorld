import { NextRequest, NextResponse } from "next/server";
import { handleError, jsonIntegrationError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { closePayment } from "@/server/integration/payment-sync";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey) return jsonIntegrationError("INVALID_IDEMPOTENCY_KEY", "缺少 Idempotency-Key", 400);
    const { id } = await context.params;
    const payment = await closePayment({ actorId: user.id, paymentId: id, idempotencyKey });
    return NextResponse.json({ data: payment, error: null, trace_id: crypto.randomUUID() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
