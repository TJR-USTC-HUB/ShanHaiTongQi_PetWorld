import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { prisma } from "@/server/db";

export async function GET() {
  try {
    await requireAdmin();
    const [toolCalls, successfulToolCalls, issues, humanIssues, reports, completeReports, orders, modelRuns, degradedRuns] = await Promise.all([
      prisma.agentToolCall.count(),
      prisma.agentToolCall.count({ where: { isError: false } }),
      prisma.issueV13.count(),
      prisma.issueV13.count({ where: { status: "HUMAN_REVIEW" } }),
      prisma.reportV13.count(),
      prisma.reportV13.count({ where: { status: { in: ["READY_FOR_REVIEW", "ACCEPTED"] } } }),
      prisma.order.count(),
      prisma.agentRun.count({ where: { modelMode: "model" } }),
      prisma.agentRun.count({ where: { degraded: true } }),
    ]);
    return jsonOk({ metrics: { toolCalls, successfulToolCalls, toolSuccessRate: toolCalls ? successfulToolCalls / toolCalls : 1, issues, humanIssues, reports, completeReports, reportCompleteness: reports ? completeReports / reports : 1, orders, modelRuns, degradedRuns, ruleFallbackRate: modelRuns ? degradedRuns / modelRuns : 0 } });
  } catch (error) { return handleError(error); }
}
