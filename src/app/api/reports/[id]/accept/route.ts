import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { acceptFulfillmentReport } from "@/server/orders/fulfillment";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const report = await acceptFulfillmentReport(id, user.id); const agent = await triggerWorkflowStage({ orderId: report.orderId, stage: "summary", trigger: "report-accepted", actorId: user.id }); return jsonOk({ report, agent }); } catch (error) { return handleError(error); } }
