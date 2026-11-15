import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { getAiUsageReport } from "@/server/admin/usage";

export async function GET() {
  try { await requireAdmin(); return jsonOk({ usage: await getAiUsageReport() }, { headers: { "cache-control": "no-store" } }); }
  catch (error) { return handleError(error); }
}
