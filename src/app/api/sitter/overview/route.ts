import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getSitterOverview } from "@/server/providers/sitter-overview";

/** Read-only account and order summaries for the hand-book sitter view. */
export async function GET() {
  try {
    const user = await requireCurrentUser();
    return jsonOk(await getSitterOverview(user), { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
