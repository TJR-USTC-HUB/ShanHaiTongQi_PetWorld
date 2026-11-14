import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createPlatformOrderFromConversation } from "@/server/orders/product-system";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";

const schema = z.object({ conversationId: z.string().min(1), petId: z.string().min(1).optional() }).strict();
export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = schema.parse(await request.json());
    const result = await createPlatformOrderFromConversation(input.conversationId, user.id, undefined, input.petId);
    const agent = await triggerWorkflowStage({ orderId: result.order.id, stage: "intake-planning", trigger: "order-created-from-conversation", actorId: user.id });
    return jsonOk({ ...result, agent }, { status: 201 });
  } catch (error) { return handleError(error); }
}
