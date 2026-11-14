import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";
import { stageSchema } from "@/server/agent/tools";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";

const inputSchema = z.object({ stage: stageSchema, trigger: z.string().trim().min(1).max(120) }).strict();

/** Explicit retry entry point for a stage. It can only be called by the
 * order owner or the assigned sitter; the returned order facts remain owned
 * by the ordinary order APIs and state machine. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const order = await prisma.order.findUnique({ where: { id }, select: { ownerId: true, sitterId: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== user.id && order.sitterId !== user.id) throw new OrderError("FORBIDDEN", "无权重试该订单的 AI 阶段");
    const input = inputSchema.parse(await request.json());
    return jsonOk({ run: await triggerWorkflowStage({ orderId: id, stage: input.stage, trigger: input.trigger, actorId: user.id }) });
  } catch (error) {
    return handleError(error);
  }
}
