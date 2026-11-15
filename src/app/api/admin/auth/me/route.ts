import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";

export async function GET() {
  try { return jsonOk({ admin: await requireAdmin() }, { headers: { "cache-control": "no-store" } }); }
  catch (error) { return handleError(error); }
}
