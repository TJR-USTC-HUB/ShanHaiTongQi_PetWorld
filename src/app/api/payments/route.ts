import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleError, jsonIntegrationError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createPayment } from "@/server/integration/payment-sync";

const inputSchema = z.object({ orderId: z.string().min(1), subjectRowId: z.string().uuid().optional(), channelId: z.string().trim().min(1).max(64).optional(), returnRouteKey: z.string().trim().min(1).max(80).optional(), description: z.string().trim().max(200).optional() });

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey) return jsonIntegrationError("INVALID_IDEMPOTENCY_KEY", "缺少 Idempotency-Key", 400);
    const input = inputSchema.parse(await request.json());
    const payment = await createPayment({ ...input, actorId: user.id, idempotencyKey });
    return NextResponse.json({ data: payment, error: null, trace_id: crypto.randomUUID() }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
