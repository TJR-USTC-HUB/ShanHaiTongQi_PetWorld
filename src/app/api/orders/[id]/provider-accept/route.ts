import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { providerAcceptProductOrder } from "@/server/orders/product-system";
import { contractConsentSchema } from "@/lib/contracts/contract-review";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const user = await requireCurrentUser(); const { id } = await context.params; const input = contractConsentSchema.parse(await request.json().catch(() => null)); return jsonOk(await providerAcceptProductOrder(id, user.id, undefined, input)); }
  catch (error) { return handleError(error); }
}
