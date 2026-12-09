import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { OrderError } from "@/server/orders/state-machine";
import { executeOrderAction, getOrderActions } from "@/server/orders/actions";

const actionSchema = z
  .object({
    action: z.enum(["CANCEL_REQUEST", "CANCEL_APPROVE", "CANCEL_DECLINE", "HIDE", "RESTORE", "DISCARD_DRAFT"]),
    reason: z.string().trim().max(500).optional(),
    requestId: z.string().min(1).max(64).optional(),
  })
  .strict();

/** GET the current viewer's permissions and existing cancellation requests. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    return jsonOk(await getOrderActions(id, user.id));
  } catch (error) {
    return handleError(error);
  }
}

/** POST /api/orders/[id]/actions requires `Idempotency-Key` header. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey) throw new OrderError("CONFLICT", "缺少 Idempotency-Key 请求头");
    if (idempotencyKey.length > 128) throw new OrderError("CONFLICT", "Idempotency-Key 过长");
    const body = actionSchema.parse(await request.json());
    const result = await executeOrderAction({
      orderId: id,
      actorId: user.id,
      action: body.action,
      reason: body.reason,
      requestId: body.requestId,
      idempotencyKey,
    });
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
