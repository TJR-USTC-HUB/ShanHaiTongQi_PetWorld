import { jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminComplaintForDisplay } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const admin = await requireAdmin(["SUPPORT", "SUPER"]); const { id } = await context.params; const reveal = new URL(request.url).searchParams.get("revealSensitive") === "1"; return jsonOk({ complaint: await readAdminComplaintForDisplay(id, admin, reveal) }); }
  catch (error) { return handleComplaintError(error); }
}
