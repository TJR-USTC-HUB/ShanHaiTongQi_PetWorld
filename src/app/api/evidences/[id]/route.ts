import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getEvidenceForActor, withdrawEvidence } from "@/server/orders/fulfillment";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const evidence = await getEvidenceForActor(id, user.id); return jsonOk({ evidence: { id: evidence.id, orderId: evidence.orderId, taskId: evidence.taskId, evidenceRole: evidence.evidenceRole, sourceState: evidence.sourceState, sha256: evidence.sha256, withdrawnAt: evidence.withdrawnAt, withdrawalReason: evidence.withdrawalReason, receivedAt: evidence.receivedAt, previewObjectKey: evidence.previewObjectKey } }); } catch (error) { return handleError(error); } }

/** 服务方撤销一张已上传的照片（上门服务进行中）；撤销后可重新拍摄上传。 */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const raw = request.headers.get("content-type")?.includes("application/json") ? await request.json().catch(() => null) : {}; const input = z.object({ reason: z.string().trim().min(1).max(500).optional() }).strict().parse(raw); return jsonOk(await withdrawEvidence({ evidenceId: id, actorId: user.id, reason: input.reason })); } catch (error) { return handleError(error); } }
