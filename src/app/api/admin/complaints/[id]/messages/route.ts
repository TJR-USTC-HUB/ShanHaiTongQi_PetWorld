import { jsonOk } from "@/app/api/_utils";
import { adminComplaintMessageSchema } from "@/lib/contracts/complaint";
import { requireAdmin } from "@/server/admin/auth";
import { addAdminComplaintMessage } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const admin = await requireAdmin(["SUPPORT", "SUPER"]); const { id } = await context.params; const input = adminComplaintMessageSchema.parse(await request.json()); return jsonOk({ complaint: await addAdminComplaintMessage(id, admin, input) }); }
  catch (error) { return handleComplaintError(error); }
}
