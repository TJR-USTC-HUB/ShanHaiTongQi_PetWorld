import { jsonOk } from "@/app/api/_utils";
import { complaintMessageSchema } from "@/lib/contracts/complaint";
import { requireCurrentUser } from "@/server/auth/session";
import { addPartyMessage } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const actor = await requireCurrentUser(); const { id } = await context.params; const input = complaintMessageSchema.parse(await request.json()); return jsonOk({ complaint: await addPartyMessage(id, actor, input) }); }
  catch (error) { return handleComplaintError(error); }
}
