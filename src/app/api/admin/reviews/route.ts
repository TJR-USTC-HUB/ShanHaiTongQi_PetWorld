import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { listReviewApplications } from "@/server/admin/reviews";

const querySchema = z.object({
  status: z.enum(["PENDING", "NEEDS_MORE_INFO", "APPROVED", "REJECTED"]).optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(["REVIEWER", "SUPER"]);
    const query = querySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    return jsonOk(await listReviewApplications(query), { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
