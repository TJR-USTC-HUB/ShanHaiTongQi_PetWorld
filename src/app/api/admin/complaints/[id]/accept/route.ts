import { jsonOk } from "@/app/api/_utils";
import { complaintActionSchema } from "@/lib/contracts/complaint";
import { requireAdmin } from "@/server/admin/auth";
import { acceptComplaint } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const admin = await requireAdmin(["SUPPORT", "SUPER"]); const { id } = await context.params; const { idempotencyKey } = complaintActionSchema.parse(await request.json()); return jsonOk({ complaint: await acceptComplaint(id, admin, idempotencyKey) }); }
  catch (error) { return handleComplaintError(error); }
}
