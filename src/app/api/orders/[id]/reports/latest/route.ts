import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getLatestFulfillmentReport } from "@/server/orders/fulfillment";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; return jsonOk({ report: await getLatestFulfillmentReport(id, user.id) }); } catch (error) { return handleError(error); } }
