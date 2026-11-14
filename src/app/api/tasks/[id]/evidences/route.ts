import { z } from "zod";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { submitTaskEvidence } from "@/server/orders/fulfillment";
const schema = z.object({ evidenceRole: z.enum(["BEFORE", "AFTER", "SINGLE"]), idempotencyKey: z.string().min(1), captureToken: z.string().min(1).optional() });
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const form = await request.formData(); const file = form.get("file"); if (!(file instanceof File)) return jsonError("INVALID_INPUT", "请提供站内相机拍摄的图片", 400); const input = schema.parse({ evidenceRole: String(form.get("evidenceRole") ?? "SINGLE"), idempotencyKey: String(form.get("idempotencyKey") ?? ""), captureToken: form.get("captureToken") ? String(form.get("captureToken")) : undefined }); return jsonOk(await submitTaskEvidence({ taskId: id, actorId: user.id, buffer: Buffer.from(await file.arrayBuffer()), mimeType: file.type, ...input }), { status: 201 }); } catch (error) { return handleError(error); } }
