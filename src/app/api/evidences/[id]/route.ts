import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getEvidenceForActor } from "@/server/orders/fulfillment";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const evidence = await getEvidenceForActor(id, user.id); return jsonOk({ evidence: { id: evidence.id, orderId: evidence.orderId, taskId: evidence.taskId, evidenceRole: evidence.evidenceRole, sourceState: evidence.sourceState, sha256: evidence.sha256, receivedAt: evidence.receivedAt, previewObjectKey: evidence.previewObjectKey } }); } catch (error) { return handleError(error); } }
