import { jsonOk } from "@/app/api/_utils";
import { complaintResolveSchema } from "@/lib/contracts/complaint";
import { requireAdmin } from "@/server/admin/auth";
import { resolveComplaint } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const admin = await requireAdmin(["SUPPORT", "SUPER"]); const { id } = await context.params; const input = complaintResolveSchema.parse(await request.json()); return jsonOk({ complaint: await resolveComplaint(id, admin, input) }); }
  catch (error) { return handleComplaintError(error); }
}
