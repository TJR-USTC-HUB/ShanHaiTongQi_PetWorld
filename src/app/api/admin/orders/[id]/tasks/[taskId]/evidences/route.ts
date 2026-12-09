import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { supplementTaskEvidenceForAdmin } from "@/server/orders/fulfillment";

const roleSchema = z.enum(["BEFORE", "AFTER", "SINGLE"]);
const reasonSchema = z.string().trim().min(3).max(500);

type Context = { params: Promise<{ id: string; taskId: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER", "SUPPORT"]);
    const { id, taskId } = await context.params;
    const requestKey = request.headers.get("idempotency-key")?.trim();
    if (!requestKey) throw new V5ApiError("INVALID_INPUT", "缺少补交材料的请求幂等编号", 400);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new V5ApiError("INVALID_INPUT", "请选择需要补交的图片文件", 400);
    const evidenceRole = roleSchema.parse(form.get("evidenceRole"));
    const reason = reasonSchema.parse(form.get("reason"));
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await supplementTaskEvidenceForAdmin({
      orderId: id,
      taskId,
      adminId: admin.id,
      buffer,
      mimeType: file.type || "application/octet-stream",
      evidenceRole,
      reason,
      requestKey,
    });
    return jsonOk(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return handleError(error);
  }
}
