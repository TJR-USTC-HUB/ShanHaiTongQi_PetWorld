import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { submitTaskData } from "@/server/orders/fulfillment";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";
const schema = z.object({ amountG: z.number().positive().optional(), answers: z.record(z.union([z.string(), z.number()])).optional(), observation: z.string().max(2000).optional(), idempotencyKey: z.string().min(1) }).strict();
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const result = await submitTaskData({ taskId: id, actorId: user.id, ...schema.parse(await request.json()) }); const agent = await triggerWorkflowStage({ orderId: result.task.orderId, stage: "verification", trigger: "task-submitted", actorId: user.id }); return jsonOk({ ...result, agent }); } catch (error) { return handleError(error); } }
