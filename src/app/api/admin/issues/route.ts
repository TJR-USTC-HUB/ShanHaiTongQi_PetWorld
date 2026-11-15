import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { listAdminIssues } from "@/server/admin/issues";

export async function GET(request: Request) {
  try {
    await requireAdmin(["SUPPORT", "SUPER"]);
    const url = new URL(request.url);
    return jsonOk({ issues: await listAdminIssues({ status: url.searchParams.get("status") ?? undefined, q: url.searchParams.get("q") ?? undefined }) });
  } catch (error) { return handleError(error); }
}
