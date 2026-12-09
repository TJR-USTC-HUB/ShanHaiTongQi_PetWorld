import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { inspectDataHealth } from "@/server/admin/data-health";
export const dynamic = "force-dynamic";
const querySchema = z.object({ ownerId: z.string().trim().min(1).max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });
export async function GET(request: Request) {
  try {
    const admin = await requireAdmin();
    const params = new URL(request.url).searchParams;
    const query = querySchema.parse({ ownerId: params.get("ownerId") ?? undefined, limit: params.get("limit") ?? undefined });
    return jsonOk(await inspectDataHealth(admin, query), { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}