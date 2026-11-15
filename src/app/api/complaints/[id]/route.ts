import { jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { readPartyComplaint } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try { const actor = await requireCurrentUser(); const { id } = await context.params; return jsonOk({ complaint: await readPartyComplaint(id, actor) }); }
  catch (error) { return handleComplaintError(error); }
}
