import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminOrderDetail } from "@/server/admin/order-read";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try { await requireAdmin(["SUPPORT", "SUPER"]); const order = await readAdminOrderDetail((await context.params).id); return order ? jsonOk({ order }, { headers: { "cache-control": "no-store" } }) : jsonError("NOT_FOUND", "订单不存在", 404); }
  catch (error) { return handleError(error); }
}
