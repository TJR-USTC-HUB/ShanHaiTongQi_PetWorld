import { NextRequest, NextResponse } from "next/server";
import { handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getPaymentStatus } from "@/server/integration/payment-sync";

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try { const user = await requireCurrentUser(); const { id } = await context.params; const payment = await getPaymentStatus({ actorId: user.id, paymentId: id }); return NextResponse.json({ data: payment, error: null, trace_id: crypto.randomUUID() }, { headers: { "cache-control": "no-store" } }); } catch (error) { return handleError(error); }
}
