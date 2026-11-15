import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { approveProductContract, draftProductContract } from "@/server/orders/product-system";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";

const schema = z.object({ action: z.enum(["draft", "approve"]), contractId: z.string().min(1).optional(), ownerEdits: z.string().trim().max(1000).optional() }).strict();
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser(); const { id } = await context.params; const input = schema.parse(await request.json());
    if (input.action === "draft") {
      const result = await draftProductContract(id, user.id, undefined, input.ownerEdits);
      const agent = await triggerWorkflowStage({ orderId: id, stage: "intake-planning", trigger: "contract-draft-created", actorId: user.id });
      return jsonOk({ ...result, agent }, { status: 201 });
    }
    if (!input.contractId) throw new z.ZodError([{ code: "custom", path: ["contractId"], message: "缺少协议编号" }]);
    const result = await approveProductContract(input.contractId, user.id);
    const agent = await triggerWorkflowStage({ orderId: id, stage: "intake-planning", trigger: "contract-approved", actorId: user.id });
    return jsonOk({ ...result, agent });
  } catch (error) { return handleError(error); }
}
