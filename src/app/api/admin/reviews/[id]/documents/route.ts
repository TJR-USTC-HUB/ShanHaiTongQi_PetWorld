import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { supplementProviderDocumentForAdmin } from "@/server/admin/reviews";

const typeSchema = z.enum(["HEALTH_REPORT", "EXPERIENCE_PROOF", "OTHER"]);
const reasonSchema = z.string().trim().min(3).max(500);

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id } = await context.params;
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey) throw new V5ApiError("INVALID_INPUT", "缺少补充材料的请求幂等编号", 400);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new V5ApiError("INVALID_INPUT", "请选择需要上传的资格材料文件", 400);
    const type = typeSchema.parse(form.get("type"));
    const reason = reasonSchema.parse(form.get("reason"));
    const rawIssuedAt = form.get("issuedAt");
    const rawExpiresAt = form.get("expiresAt");
    const setAsHealthReport = form.get("setAsHealthReport") === "true";
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await supplementProviderDocumentForAdmin({
      applicationId: id,
      adminId: admin.id,
      type,
      buffer,
      mimeType: file.type || "application/octet-stream",
      originalName: file.name || "document",
      issuedAt: typeof rawIssuedAt === "string" && rawIssuedAt.trim() ? rawIssuedAt.trim() : null,
      expiresAt: typeof rawExpiresAt === "string" && rawExpiresAt.trim() ? rawExpiresAt.trim() : null,
      setAsHealthReport,
      reason,
      idempotencyKey,
    });
    return jsonOk(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return handleError(error);
  }
}
