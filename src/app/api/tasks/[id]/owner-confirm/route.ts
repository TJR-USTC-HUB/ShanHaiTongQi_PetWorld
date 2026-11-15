import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { ownerConfirmTask } from "@/server/orders/fulfillment";

const schema = z.object({ note: z.string().trim().min(2, "请写明确认通过的理由（至少 2 个字）").max(200) });

/** 主人确认：AI 核验没通过时，以主人的判断为准。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = schema.parse(await request.json().catch(() => ({})));
    return jsonOk({ task: await ownerConfirmTask({ taskId: id, ownerId: user.id, note: input.note }) });
  } catch (error) {
    return handleError(error);
  }
}
