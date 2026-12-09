import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { adminOrdersListSchema, listAdminOrders } from "@/server/admin/order-read";

export async function GET(request: Request) {
  try { await requireAdmin(["SUPPORT", "SUPER"]); const query = adminOrdersListSchema.parse(Object.fromEntries(new URL(request.url).searchParams)); return jsonOk(await listAdminOrders(query), { headers: { "cache-control": "no-store" } }); }
  catch (error) { return handleError(error); }
}
