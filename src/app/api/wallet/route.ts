import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getWallet } from "@/server/orders/wallet";

/** 当前用户的模拟余额与最近流水。 */
export async function GET() {
  try {
    const user = await requireCurrentUser();
    return jsonOk({ wallet: await getWallet(user.id) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
