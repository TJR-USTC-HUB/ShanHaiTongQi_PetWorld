import { jsonOk } from "@/app/api/_utils";
import { complaintActionSchema } from "@/lib/contracts/complaint";
import { requireCurrentUser } from "@/server/auth/session";
import { reopenComplaint } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const actor = await requireCurrentUser(); const { id } = await context.params; const { idempotencyKey } = complaintActionSchema.parse(await request.json()); return jsonOk({ complaint: await reopenComplaint(id, actor, idempotencyKey) }); }
  catch (error) { return handleComplaintError(error); }
}
