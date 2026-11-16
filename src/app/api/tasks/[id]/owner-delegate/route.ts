import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { ownerDelegateTask } from "@/server/orders/fulfillment";

/** 主人选择“AI 自行判定”：以 AI 的核验结论为准（AI 还没核验完就等它完成后自动处理）。 */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    return jsonOk(await ownerDelegateTask({ taskId: id, ownerId: user.id }));
  } catch (error) {
    return handleError(error);
  }
}
