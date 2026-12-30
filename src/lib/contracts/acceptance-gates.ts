/** Shared owner-acceptance gates. Server acceptFulfillmentReport is the authority. */

export const ACCEPTANCE_BLOCKING_ISSUE_TYPES = [
  "OWNER_REJECTED",
  "PET_SAFETY_CONCERN",
  "EVIDENCE_CAPTURE_UNAVAILABLE",
  "MISSING_EVIDENCE",
] as const;

export type AcceptanceBlockingIssueType = (typeof ACCEPTANCE_BLOCKING_ISSUE_TYPES)[number];

const BLOCKING = new Set<string>(ACCEPTANCE_BLOCKING_ISSUE_TYPES);

export type AcceptanceIssueLike = {
  id: string;
  type: string;
  status: string;
  reason?: string | null;
  taskId?: string | null;
};

export type AcceptanceBlocker = {
  issueId: string;
  type: string;
  reason: string;
  scope: "order" | "task";
  taskId?: string;
  taskTitle?: string;
};

export function isAcceptanceBlockingIssue(issue: Pick<AcceptanceIssueLike, "type" | "status">): boolean {
  return issue.status !== "RESOLVED" && BLOCKING.has(issue.type);
}

export function collectAcceptanceBlockers(input: {
  orderIssues?: readonly AcceptanceIssueLike[] | null;
  tasks?: readonly { id: string; title?: string | null; issues?: readonly AcceptanceIssueLike[] | null }[] | null;
}): AcceptanceBlocker[] {
  const blockers: AcceptanceBlocker[] = [];
  for (const issue of input.orderIssues || []) {
    if (!isAcceptanceBlockingIssue(issue)) continue;
    blockers.push({
      issueId: issue.id,
      type: issue.type,
      reason: String(issue.reason || "").trim() || "存在未解决的订单级工单",
      scope: "order",
    });
  }
  for (const task of input.tasks || []) {
    for (const issue of task.issues || []) {
      if (!isAcceptanceBlockingIssue(issue)) continue;
      blockers.push({
        issueId: issue.id,
        type: issue.type,
        reason: String(issue.reason || "").trim() || "存在未解决工单",
        scope: "task",
        taskId: task.id,
        ...(task.title ? { taskTitle: String(task.title) } : {}),
      });
    }
  }
  return blockers;
}

export function acceptanceBlockLabel(type: string): string {
  switch (type) {
    case "OWNER_REJECTED":
      return "主人未通过";
    case "PET_SAFETY_CONCERN":
      return "安全关注";
    case "EVIDENCE_CAPTURE_UNAVAILABLE":
      return "采集不可用";
    case "MISSING_EVIDENCE":
      return "缺少证据";
    default:
      return "待处理工单";
  }
}
