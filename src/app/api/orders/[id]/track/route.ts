import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getWalkTrack } from "@/server/orders/fulfillment";

/** 主人或服务方查看这单遛狗的实时轨迹：累计时长、距离、最近定位和用于画线的定位点。 */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    return jsonOk({ track: await getWalkTrack({ orderId: id, actorId: user.id }) });
  } catch (error) { return handleError(error); }
}
