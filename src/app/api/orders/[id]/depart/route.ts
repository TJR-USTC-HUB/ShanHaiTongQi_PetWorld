import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { markProviderDeparted } from "@/server/orders/state-machine";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const event = await markProviderDeparted({ orderId: id, providerUserId: user.id, idempotencyKey: `provider-departed:${id}` });
    return jsonOk({ event });
  } catch (error) { return handleError(error); }
}
