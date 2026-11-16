import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { ownerRejectTask } from "@/server/orders/fulfillment";

const schema = z.object({ note: z.string().trim().max(200).optional() });

/** 主人“不通过”：看过照片和记录觉得没做到位。AI 核验只是参考，以主人的判断为准。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = schema.parse(await request.json().catch(() => ({})));
    return jsonOk({ task: await ownerRejectTask({ taskId: id, ownerId: user.id, note: input.note }) });
  } catch (error) {
    return handleError(error);
  }
}
