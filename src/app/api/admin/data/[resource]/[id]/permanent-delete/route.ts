import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { previewPermanentDelete, purgeDeletedRecord } from "@/server/admin/permanent-delete";

export const dynamic = "force-dynamic";

const previewSchema = z.object({
  action: z.literal("PREVIEW"),
  jobId: z.string().min(4).max(200),
}).strict();

const executeSchema = z.object({
  action: z.literal("EXECUTE"),
  jobId: z.string().min(4).max(200),
  confirmation: z.string(),
  reason: z.string().min(3).max(1000),
  idempotencyKey: z.string().min(4).max(200),
}).strict();

const bodySchema = z.discriminatedUnion("action", [previewSchema, executeSchema]);

export async function POST(request: Request, context: { params: Promise<{ resource: string; id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    const body = bodySchema.parse(await request.json());
    const actor = { id: admin.id, role: "SUPER" as const };
    if (body.action === "PREVIEW") {
      const preview = await previewPermanentDelete(actor, resource, id, { jobId: body.jobId });
      return jsonOk(preview);
    }
    const result = await purgeDeletedRecord(actor, resource, id, {
      jobId: body.jobId,
      confirmation: body.confirmation,
      reason: body.reason,
      idempotencyKey: body.idempotencyKey,
    });
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
