import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { getAdminFulfillment } from "@/server/admin/order-read";

/** 后台：这单每个任务的状态与核验结论；遛狗单附轨迹。只读。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(["SUPPORT", "SUPER"]);
    const { id } = await context.params;
    const data = await getAdminFulfillment(id);
    return data ? jsonOk(data, { headers: { "cache-control": "no-store" } }) : jsonError("NOT_FOUND", "订单不存在", 404);
  } catch (error) { return handleError(error); }
}
