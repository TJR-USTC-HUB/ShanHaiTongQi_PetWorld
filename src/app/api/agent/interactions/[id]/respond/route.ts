import { z } from "zod";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { respondAgentInteraction } from "@/server/agent/workflow-memory";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";

const inputSchema = z.object({ action: z.enum(["accept", "decline", "cancel"]), result: z.record(z.unknown()).optional(), idempotencyKey: z.string().trim().min(8).max(128).optional() }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    const interaction = await respondAgentInteraction({ id, actorId: user.id, ...input });
    const resumed = interaction.status === "ACCEPTED" || interaction.status === "DECLINED" || interaction.status === "CANCELLED" ? await triggerWorkflowStage({ orderId: interaction.orderId, stage: interaction.stage as "intake-planning" | "verification" | "summary", trigger: "interaction-response", actorId: user.id }) : null;
    return jsonOk({ interaction, resumed });
  } catch (error) {
    if (error instanceof Error && error.message === "AGENT_INTERACTION_FORBIDDEN") return jsonError("FORBIDDEN", "这条交互不属于当前账号", 403);
    return handleError(error);
  }
}
