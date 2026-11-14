import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { requestTaskHumanReview } from "@/server/orders/fulfillment";

const schema = z.object({ reason: z.string().trim().min(1).max(200).optional() });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = schema.parse(await request.json().catch(() => ({})));
    return jsonOk({ issue: await requestTaskHumanReview({ taskId: id, actorId: user.id, reason: input.reason }) }, { status: 201 });
  } catch (error) {
    return handleError(error);
  }
}
