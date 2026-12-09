import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getProductOrder } from "@/server/orders/product-system";
import { buildOrderProgress } from "@/server/orders/progress";

// Owner and the assigned provider read the same factual timeline projection.
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const order = await getProductOrder(id, user.id);
    return jsonOk({ progress: buildOrderProgress(order) });
  } catch (error) {
    return handleError(error);
  }
}
