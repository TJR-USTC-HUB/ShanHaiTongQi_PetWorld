import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { issueCaptureToken } from "@/server/orders/fulfillment";
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; return jsonOk(await issueCaptureToken({ taskId: id, actorId: user.id })); } catch (error) { return handleError(error); } }
