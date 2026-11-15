import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { getReviewApplication } from "@/server/admin/reviews";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(["REVIEWER", "SUPER"]);
    return jsonOk(await getReviewApplication((await context.params).id), { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
