import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { decideAdminIssue } from "@/server/admin/issues";

const schema = z.object({
  decision: z.enum(["RESOLVED", "WAITING_RESUBMISSION"]),
  reason: z.string().trim().min(4).max(1000),
  idempotencyKey: z.string().min(8).max(120),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const { id } = await context.params;
    const input = schema.parse(await request.json());
    return jsonOk({ issue: await decideAdminIssue({ issueId: id, adminId: admin.id, ...input }) });
  } catch (error) { return handleError(error); }
}
