import { randomUUID } from "node:crypto";
import { Prisma, type IssueStatusV13 } from "@prisma/client";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";
import { recordAdminAction } from "@/server/admin/audit";
import { isDemoSuper } from "@/server/admin/demo";

const visibleStatuses: IssueStatusV13[] = ["OPEN", "WAITING_RESUBMISSION", "RECHECKING", "HUMAN_REVIEW", "RESOLVED", "UNRESOLVED"];
type Decision = "RESOLVED" | "WAITING_RESUBMISSION";

export async function listAdminIssues(input: { status?: string; q?: string }) {
  if (input.status && !visibleStatuses.includes(input.status as IssueStatusV13)) throw new OrderError("CONFLICT", "工单状态无效");
  const q = input.q?.trim().slice(0, 80);
  const issues = await prisma.issueV13.findMany({
    where: {
      ...(input.status ? { status: input.status as IssueStatusV13 } : {}),
      ...(q ? { OR: [{ orderId: { contains: q } }, { id: { contains: q } }, { type: { contains: q, mode: "insensitive" } }, { task: { title: { contains: q, mode: "insensitive" } } }] } : {}),
    },
    select: { id: true, orderId: true, taskId: true, type: true, severity: true, status: true, reason: true, resolution: true, createdAt: true, updatedAt: true, resubmissionCount: true, order: { select: { id: true, status: true } }, task: { select: { id: true, title: true } } },
    take: 200,
  });
  return issues.map((issue) => ({ ...issue, priority: issue.severity === "HIGH" ? "HIGH" : "NORMAL" }))
    .sort((a, b) => (a.status === "HUMAN_REVIEW" ? -1 : 0) - (b.status === "HUMAN_REVIEW" ? -1 : 0) || (a.priority === "HIGH" ? -1 : 0) - (b.priority === "HIGH" ? -1 : 0) || b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function decideAdminIssue(input: { issueId: string; adminId: string; decision: Decision; reason: string; idempotencyKey: string }) {
  const demoAdmin = await isDemoSuper(input.adminId);
  const reason = input.reason.trim() || (demoAdmin ? "路演演示操作" : "");
  if ((!demoAdmin && reason.length < 4) || reason.length > 1000) throw new OrderError("CONFLICT", "请填写 4–1000 字的人工处理依据");
  if (!input.idempotencyKey || input.idempotencyKey.length > 120) throw new OrderError("CONFLICT", "处理请求缺少幂等标识");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "IssueV13" WHERE "id" = ${input.issueId} FOR UPDATE`;
    const issue = await tx.issueV13.findUnique({ where: { id: input.issueId }, include: { order: { select: { id: true, ownerId: true, sitterId: true } }, task: { select: { id: true, visitId: true, contractVersion: true } } } });
    if (!issue) throw new OrderError("NOT_FOUND", "工单不存在");
    const previous = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: issue.orderId, idempotencyKey: input.idempotencyKey } } });
    if (previous) return tx.issueV13.findUniqueOrThrow({ where: { id: issue.id } });
    if (!demoAdmin && !["HUMAN_REVIEW", "WAITING_RESUBMISSION", "OPEN", "UNRESOLVED"].includes(issue.status)) throw new OrderError("CONFLICT", "工单状态已经变化，请刷新后重试");
    const traceId = `tr_${randomUUID()}`;
    const updated = await tx.issueV13.update({ where: { id: issue.id }, data: { status: input.decision, assignedTo: input.adminId, resolution: { decision: input.decision, reason, adminId: input.adminId, decidedAt: new Date().toISOString(), previousStatus: issue.status, demoOverride: demoAdmin } } });
    const otherOpenIssues = input.decision === "RESOLVED" && issue.task ? await tx.issueV13.count({ where: { taskId: issue.task.id, id: { not: issue.id }, status: { not: "RESOLVED" } } }) : 0;
    if (!demoAdmin && input.decision === "RESOLVED" && issue.task && otherOpenIssues === 0) {
      const latest = await tx.verificationV13.findFirst({ where: { taskId: issue.task.id }, orderBy: { version: "desc" }, select: { version: true, evidenceIds: true } });
      await tx.verificationV13.create({ data: { orderId: issue.orderId, visitId: issue.task.visitId, taskId: issue.task.id, contractVersion: issue.task.contractVersion, version: (latest?.version ?? 0) + 1, evidenceIds: latest?.evidenceIds ?? [], ruleFindings: ["HUMAN_DECISION"], fulfillmentState: "HUMAN_CONFIRMED", reason, recommendedAction: "ACCEPT", traceId } });
      await tx.taskV13.update({ where: { id: issue.task.id }, data: { fulfillmentState: "HUMAN_CONFIRMED" } });
    }
    if (input.decision === "WAITING_RESUBMISSION" && issue.order.sitterId) {
      await tx.notificationV13.create({ data: { userId: issue.order.sitterId, orderId: issue.orderId, issueId: issue.id, type: "HUMAN_RESUBMISSION_REQUESTED", priority: issue.severity === "HIGH" ? "HIGH" : "NORMAL", message: `工单需要补充材料：${reason}`, traceId } });
    }
    if (input.decision === "RESOLVED") await tx.notificationV13.create({ data: { userId: issue.order.ownerId, orderId: issue.orderId, issueId: issue.id, type: "HUMAN_ISSUE_RESOLVED", priority: "NORMAL", message: demoAdmin ? "工单已作路演演示处理，履约核验不受此操作影响" : "订单工单已由人工处理，请查看记录", traceId } });
    await tx.orderEventV13.create({ data: { orderId: issue.orderId, actorId: input.adminId, eventType: "ISSUE_HUMAN_DECISION", payload: { issueId: issue.id, decision: input.decision, reason, demoOverride: demoAdmin }, traceId, idempotencyKey: input.idempotencyKey } });
    await recordAdminAction({ adminId: input.adminId, action: "ISSUE_HUMAN_DECISION", targetType: "IssueV13", targetId: issue.id, detail: { decision: input.decision, previousStatus: issue.status, reason, traceId, demoOverride: demoAdmin } }, tx);
    return updated;
  });
}

function safePayload(value: Prisma.JsonValue) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { fields: [] as string[] };
  return { fields: Object.keys(value).filter((key) => !/address|phone|location|door|secret|raw|text|content/i.test(key)).slice(0, 12) };
}

export async function getAdminOrderTimeline(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: {
    id: true, status: true,
    eventsV13: { orderBy: { createdAt: "asc" }, select: { id: true, eventType: true, actorId: true, payload: true, traceId: true, createdAt: true } },
    issuesV13: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, status: true, reason: true, severity: true, resubmissionCount: true, createdAt: true, updatedAt: true } },
    notificationsV13: { orderBy: { createdAt: "asc" }, select: { id: true, issueId: true, type: true, priority: true, message: true, traceId: true, createdAt: true } },
  } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  return { ...order, eventsV13: order.eventsV13.map((event) => ({ ...event, payload: safePayload(event.payload) })) };
}
