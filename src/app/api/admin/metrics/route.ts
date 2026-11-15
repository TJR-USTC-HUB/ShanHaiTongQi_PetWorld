import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";

export async function GET() {
  try {
    const user = await requireCurrentUser();
    if (user.role !== "ADMIN") throw new OrderError("FORBIDDEN", "只有管理员可以查看岗位看板");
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
