import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { payOrderFromWallet } from "@/server/orders/wallet";

/** 主人付款（模拟余额）：订单完成并验收后扣除模拟余额，并把本次会话归入历史。 */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    return jsonOk({ payment: await payOrderFromWallet({ orderId: id, actorId: user.id }) }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
