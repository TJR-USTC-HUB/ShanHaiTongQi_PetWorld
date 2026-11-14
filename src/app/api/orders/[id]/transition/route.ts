import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { transitionOrder } from "@/server/orders/state-machine";

const inputSchema = z.object({ nextStatus: z.enum(["IN_PROGRESS"]) }).strict();

/** Provider-only履约状态 transition. The domain state machine remains authoritative. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    const order = await transitionOrder({ orderId: id, actorId: user.id, nextStatus: input.nextStatus, idempotencyKey: `order-status:${id}:${input.nextStatus}` });
    return jsonOk({ order });
  } catch (error) { return handleError(error); }
}
