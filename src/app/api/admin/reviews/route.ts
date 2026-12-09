import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { adminReviewsListSchema, listReviewApplications } from "@/server/admin/reviews";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(["REVIEWER", "SUPER"]);
    const query = adminReviewsListSchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    return jsonOk(await listReviewApplications(query), { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
