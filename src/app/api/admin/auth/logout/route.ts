import { handleError, jsonOk } from "@/app/api/_utils";
import { revokeAdminSession } from "@/server/admin/auth";

export async function POST() {
  try { await revokeAdminSession(); return jsonOk({ ok: true }, { headers: { "cache-control": "no-store" } }); }
  catch (error) { return handleError(error); }
}
