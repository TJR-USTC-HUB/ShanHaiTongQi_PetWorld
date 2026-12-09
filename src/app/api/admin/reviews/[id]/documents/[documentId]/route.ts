import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { privateFileResponse } from "@/app/api/admin/_private-file";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminProviderDocument } from "@/server/admin/private-files";
import { maintainProviderDocumentForAdmin } from "@/server/admin/reviews";

const patchSchema = z.object({
  status: z.enum(["SUBMITTED", "ACCEPTED", "REJECTED", "EXPIRED"]),
  expectedStatus: z.enum(["SUBMITTED", "ACCEPTED", "REJECTED", "EXPIRED"]).optional(),
  issuedAt: z.string().trim().max(40).nullable().optional(),
  expiresAt: z.string().trim().max(40).nullable().optional(),
  reason: z.string().trim().min(3).max(500),
}).strict();

export async function GET(_request: Request, context: { params: Promise<{ id: string; documentId: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id, documentId } = await context.params;
    return privateFileResponse(await readAdminProviderDocument(id, documentId, admin.id));
  } catch (error) { return handleError(error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string; documentId: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id, documentId } = await context.params;
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey) throw new V5ApiError("INVALID_INPUT", "缺少材料维护的请求幂等编号", 400);
    const body = patchSchema.parse(await request.json());
    const result = await maintainProviderDocumentForAdmin({
      applicationId: id,
      documentId,
      adminId: admin.id,
      status: body.status,
      expectedStatus: body.expectedStatus,
      issuedAt: body.issuedAt,
      expiresAt: body.expiresAt,
      reason: body.reason,
      idempotencyKey,
    });
    return jsonOk(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return handleError(error); }
}
