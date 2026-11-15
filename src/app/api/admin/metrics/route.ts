import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { prisma } from "@/server/db";

export async function GET() {
  try {
    await requireAdmin();
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const days = Array.from({ length: 7 }, (_, index) => {
      const start = new Date(today);
      start.setUTCDate(start.getUTCDate() - (6 - index));
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + 1);
      return { start, end };
    });
    const [toolCalls, successfulToolCalls, issues, humanIssues, reports, completeReports, orders, modelRuns, degradedRuns, orderStates, complaintStates, issueStates, providerStates, pendingReviews, weeklyCounts, serviceTypeStates] = await Promise.all([
      prisma.agentToolCall.count(),
      prisma.agentToolCall.count({ where: { isError: false } }),
      prisma.issueV13.count(),
      prisma.issueV13.count({ where: { status: "HUMAN_REVIEW" } }),
      prisma.reportV13.count(),
      prisma.reportV13.count({ where: { status: { in: ["READY_FOR_REVIEW", "ACCEPTED"] } } }),
      prisma.order.count(),
      prisma.agentRun.count({ where: { modelMode: "model" } }),
      prisma.agentRun.count({ where: { degraded: true } }),
      prisma.order.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.complaint.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.issueV13.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.providerProfile.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.providerApplication.count({ where: { status: "pending" } }),
      Promise.all(days.map(({ start, end }) => prisma.order.count({ where: { createdAt: { gte: start, lt: end } } }))),
      prisma.order.groupBy({ by: ["serviceType"], _count: { _all: true } }),
    ]);
    return jsonOk({ metrics: {
      toolCalls, successfulToolCalls, toolSuccessRate: toolCalls ? successfulToolCalls / toolCalls : 1,
      issues, humanIssues, reports, completeReports, reportCompleteness: reports ? completeReports / reports : 1,
      orders, modelRuns, degradedRuns, ruleFallbackRate: modelRuns ? degradedRuns / modelRuns : 0,
      pendingReviews,
      // 旧值 CAT_HOME_VISIT 并入“上门喂养照护”
      serviceTypes: Object.entries(serviceTypeStates.reduce<Record<string, number>>((acc, row) => { const key = row.serviceType === "CAT_HOME_VISIT" ? "PET_HOME_VISIT" : row.serviceType; acc[key] = (acc[key] ?? 0) + row._count._all; return acc; }, {})).map(([status, count]) => ({ status, count })),
      orderStates: orderStates.map((row) => ({ status: row.status, count: row._count._all })),
      complaintStates: complaintStates.map((row) => ({ status: row.status, count: row._count._all })),
      issueStates: issueStates.map((row) => ({ status: row.status, count: row._count._all })),
      providerStates: providerStates.map((row) => ({ status: row.status, count: row._count._all })),
      weeklyOrders: days.map(({ start }, index) => ({ day: start.toISOString().slice(0, 10), count: weeklyCounts[index] })),
    } }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
