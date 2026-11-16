import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { submitTaskData } from "@/server/orders/fulfillment";
import { scheduleVerificationStage } from "@/server/agent/workflow-runner";
import { realModelActive, scheduleTaskVerification } from "@/server/agent/verification-queue";
const schema = z.object({ amountG: z.number().positive().optional(), answers: z.record(z.union([z.string(), z.number()])).optional(), observation: z.string().max(2000).optional(), idempotencyKey: z.string().min(1) }).strict();
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const result = await submitTaskData({ taskId: id, actorId: user.id, deferVerification: realModelActive(), ...schema.parse(await request.json()) }); const agent = realModelActive() ? scheduleTaskVerification({ taskId: id, orderId: result.task.orderId, actorId: user.id, trigger: "task-submitted" }) : await scheduleVerificationStage({ orderId: result.task.orderId, trigger: "task-submitted", actorId: user.id }); return jsonOk({ ...result, agent }); } catch (error) { return handleError(error); } }
