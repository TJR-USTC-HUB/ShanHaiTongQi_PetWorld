import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";
import { approveProductContract, draftProductContract, updateProductContractDetails } from "@/server/orders/product-system";
import { productContractActionSchema } from "@/lib/contracts/contract-review";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser(); const { id } = await context.params; const input = productContractActionSchema.parse(await request.json().catch(() => null));
    if (input.action === "draft") {
      const result = await draftProductContract(id, user.id, undefined, input.ownerEdits);
      const agent = await triggerWorkflowStage({ orderId: id, stage: "intake-planning", trigger: "contract-draft-created", actorId: user.id });
      return jsonOk({ ...result, agent }, { status: 201 });
    }
    if (input.action === "update_details") return jsonOk(await updateProductContractDetails(id, user.id, input.details), { status: 201 });
    const { action: _action, ...consent } = input;
    void _action;
    const result = await approveProductContract(input.contractId, user.id, undefined, consent, id);
    const agent = await triggerWorkflowStage({ orderId: id, stage: "intake-planning", trigger: "contract-approved", actorId: user.id });
    return jsonOk({ ...result, agent });
  } catch (error) { return handleError(error); }
}
