import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { recheckIssue } from "@/server/orders/fulfillment";

/** Re-run the deterministic checks after the assigned sitter supplies more evidence. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    return jsonOk({ result: await recheckIssue(id, user.id) });
  } catch (error) {
    return handleError(error);
  }
}
