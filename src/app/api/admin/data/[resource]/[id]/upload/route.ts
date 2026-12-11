import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { requireAdmin } from "@/server/admin/auth";
import { uploadManagedContent } from "@/server/admin/managed-content";
import { supplementProviderDocumentForAdmin } from "@/server/admin/reviews";
import { supplementTaskEvidenceForAdmin } from "@/server/orders/fulfillment";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ resource: string; id: string }> };

/** 通用上限与各下游服务真实接受的字节上限（12MB 为统一 multipart 兜底，具体服务另行校验）。 */
const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const MAX_PROVIDER_DOC_BYTES = 10 * 1024 * 1024;

const MANAGED_UPLOAD_RESOURCES = new Set<string>(["media", "pocket-assets", "voices"]);

const evidenceRoleSchema = z.enum(["BEFORE", "AFTER", "SINGLE"]);
const providerDocumentTypeSchema = z.enum(["HEALTH_REPORT", "EXPERIENCE_PROOF", "OTHER"]);
const reasonSchema = z.string().trim().min(3).max(1000);
const keySchema = z.string().trim().min(4).max(200);

function readHeader(request: Request, name: string): string | undefined {
  const value = request.headers.get(name);
  return value && value.trim() ? value.trim() : undefined;
}

function readFormText(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseDataField(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw !== "string") {
    if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
    throw new V5ApiError("VALIDATION_ERROR", "data 必须为 JSON 对象", 400);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new V5ApiError("VALIDATION_ERROR", "data 不是有效的 JSON", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new V5ApiError("VALIDATION_ERROR", "data 必须为 JSON 对象", 400);
  }
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length > 64) throw new V5ApiError("VALIDATION_ERROR", "data 字段过多", 400);
  return record;
}

function withField(data: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return data;
  return { ...data, [key]: value };
}

export async function POST(request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    if (typeof resource !== "string" || resource.trim().length === 0) {
      throw new V5ApiError("INVALID_INPUT", "缺少管理资源标识", 400);
    }
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new V5ApiError("INVALID_INPUT", "缺少目标编号", 400);
    }

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new V5ApiError("VALIDATION_ERROR", "请选择需要上传的文件", 400);
    if (file.size <= 0) throw new V5ApiError("VALIDATION_ERROR", "上传文件为空", 400);
    if (file.size > MAX_UPLOAD_BYTES) throw new V5ApiError("FILE_TOO_LARGE", "文件超过大小限制", 413);

    const reason = reasonSchema.parse(readFormText(form, "reason") ?? readHeader(request, "x-admin-reason") ?? "");
    const idempotencyKey = keySchema.parse(readFormText(form, "idempotencyKey") ?? readHeader(request, "idempotency-key") ?? "");

    const data = parseDataField(readFormText(form, "data") ?? form.get("data") ?? undefined);

    if (MANAGED_UPLOAD_RESOURCES.has(resource)) {
      const merged = withField(withField(data, "type", readFormText(form, "type")), "evidenceRole", readFormText(form, "evidenceRole"));
      const result = await uploadManagedContent(
        { id: admin.id, role: "SUPER" },
        resource as "media" | "pocket-assets" | "voices",
        id,
        { file, data: merged, reason, idempotencyKey },
      );
      return jsonOk({ id: result.id }, { headers: { "cache-control": "private, no-store" } });
    }

    if (resource === "evidences") {
      if (file.size > MAX_EVIDENCE_BYTES) throw new V5ApiError("FILE_TOO_LARGE", "补交材料仅支持不超过 10MB 的图片", 413);
      const task = await prisma.taskV13.findUnique({ where: { id }, select: { id: true, orderId: true } });
      if (!task) throw new V5ApiError("NOT_FOUND", "该订单下不存在此任务", 404);
      const evidenceRole = evidenceRoleSchema.parse(readFormText(form, "evidenceRole") ?? (typeof data.evidenceRole === "string" ? data.evidenceRole : undefined));
      const buffer = Buffer.from(await file.arrayBuffer());
      const result = await supplementTaskEvidenceForAdmin({
        orderId: task.orderId,
        taskId: task.id,
        adminId: admin.id,
        buffer,
        mimeType: file.type || "application/octet-stream",
        evidenceRole,
        reason,
        requestKey: idempotencyKey,
      });
      return jsonOk({ id: result.evidence.id }, { headers: { "cache-control": "private, no-store" } });
    }

    if (resource === "provider-documents") {
      if (file.size > MAX_PROVIDER_DOC_BYTES) throw new V5ApiError("FILE_TOO_LARGE", "资格材料仅支持不超过 10MB 的 PDF 或图片", 413);
      const application = await prisma.providerApplication.findUnique({ where: { id } });
      if (!application || application.id !== id) throw new V5ApiError("NOT_FOUND", "申请不存在", 404);
      const rawType = readFormText(form, "type") ?? (typeof data.type === "string" ? data.type : undefined);
      const type = providerDocumentTypeSchema.parse(rawType);
      const rawIssuedAt = readFormText(form, "issuedAt") ?? (typeof data.issuedAt === "string" ? data.issuedAt : undefined);
      const rawExpiresAt = readFormText(form, "expiresAt") ?? (typeof data.expiresAt === "string" ? data.expiresAt : undefined);
      const setAsHealthReport = (readFormText(form, "setAsHealthReport") ?? (typeof data.setAsHealthReport === "boolean" ? String(data.setAsHealthReport) : undefined)) === "true";
      const buffer = Buffer.from(await file.arrayBuffer());
      const result = await supplementProviderDocumentForAdmin({
        applicationId: application.id,
        adminId: admin.id,
        type,
        buffer,
        mimeType: file.type || "application/octet-stream",
        originalName: file.name || "document",
        issuedAt: rawIssuedAt ?? null,
        expiresAt: rawExpiresAt ?? null,
        setAsHealthReport,
        reason,
        idempotencyKey,
      });
      const created = result.documents.find((doc) => doc.type === type);
      if (!created) throw new V5ApiError("CONFLICT", "资格材料补充未返回新记录", 409);
      return jsonOk({ id: created.id }, { headers: { "cache-control": "private, no-store" } });
    }

    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持上传", 400);
  } catch (error) {
    return handleError(error);
  }
}
