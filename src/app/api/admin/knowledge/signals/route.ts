import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { listKnowledgeSignals } from "@/server/knowledge/store";

export async function GET(request: Request) {
  try {
    await requireAdmin(["REVIEWER", "SUPER"]);
    const status = new URL(request.url).searchParams.get("status") ?? undefined;
    return jsonOk({ signals: await listKnowledgeSignals({ status }) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
