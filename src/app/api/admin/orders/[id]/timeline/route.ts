import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { getAdminOrderTimeline } from "@/server/admin/issues";
import { prisma } from "@/server/db";

function redactedFields(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { fields: [] as string[] };
  return { fields: Object.keys(value).filter((key) => !/address|phone|location|door|secret|raw|text|content|password|token/i.test(key)).slice(0, 12) };
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(["SUPPORT", "SUPER"]);
    const { id } = await context.params;
    const timeline = await getAdminOrderTimeline(id);
    const agent = await prisma.order.findUniqueOrThrow({ where: { id }, select: {
      agentRuns: { orderBy: { createdAt: "asc" }, select: { id: true, stage: true, trigger: true, modelMode: true, status: true, degraded: true, steps: true, memoryVersion: true, traceId: true, createdAt: true } },
      agentToolCalls: { orderBy: { createdAt: "asc" }, select: { id: true, runId: true, stage: true, toolName: true, durationMs: true, isError: true, degraded: true, traceId: true, createdAt: true, inputRedacted: true, outputRedacted: true } },
    } });
    return jsonOk({ timeline: { ...timeline, agentRuns: agent.agentRuns,
      agentToolCalls: agent.agentToolCalls.map((call) => ({ ...call, inputRedacted: redactedFields(call.inputRedacted), outputRedacted: redactedFields(call.outputRedacted) })),
    } });
  } catch (error) {
    return handleError(error);
  }
}
