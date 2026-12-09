/**
 * Pure projection of a product order into one factual timeline shared by the
 * owner and the assigned provider. Input mirrors the object returned by
 * `getProductOrder`; every field is optional so partial fixtures stay usable.
 * Raw payloads (address, phone, unknown event codes) are never echoed.
 *
 * FulfillmentStateV13 (real enum):
 *   SELF_REPORTED | EVIDENCE_SUPPORTED | INSUFFICIENT | INCONSISTENT | HUMAN_REVIEW | HUMAN_CONFIRMED
 * Only EVIDENCE_SUPPORTED and HUMAN_CONFIRMED count as a pass. HUMAN_REVIEW needs
 * a human decision. SELF_REPORTED is only the provider's own claim and must never
 * be treated as an AI/system pass.
 */

export type ProgressNodeState = "done" | "active" | "pending" | "attention" | "cancelled";
export type ProgressReferenceKind = "contract" | "task" | "evidence" | "verification" | "report" | "complaint" | "payment";

export interface ProgressReference {
  kind: ProgressReferenceKind;
  id: string;
  label: string;
}

export interface ProgressNode {
  id: string;
  phase: string;
  title: string;
  state: ProgressNodeState;
  actorLabel: string;
  at: string | null;
  summary: string;
  nextAction: string | null;
  references: ProgressReference[];
  children: ProgressNode[];
}

export interface OrderProgress {
  orderId: string;
  status: string;
  currentLabel: string;
  nextAction: string | null;
  nodes: ProgressNode[];
}

export interface ProgressEvidenceInput {
  withdrawnAt?: Date | string | null;
  withdrawalReason?: string | null;
  id: string;
  evidenceRole?: string | null;
  duplicateFlag?: boolean | null;
  receivedAt?: Date | string | null;
  capturedAt?: Date | string | null;
}

export interface ProgressVerificationInput {
  id: string;
  version?: number | null;
  fulfillmentState?: string | null;
  /** Real stored reason string; surfaced only as a safe summary field. */
  reason?: string | null;
  /** Real stored recommended action; surfaced only as a safe summary field. */
  recommendedAction?: string | null;
  createdAt?: Date | string | null;
}

export interface ProgressIssueInput {
  id: string;
  status?: string | null;
  /** Real task id this issue belongs to; never the issue id itself. */
  taskId?: string | null;
  reason?: string | null;
  resubmissionCount?: number | null;
  createdAt?: Date | string | null;
}

export interface ProgressTaskInput {
  id: string;
  title?: string | null;
  sequenceNo?: number | null;
  /** Real TaskStatusV13: PENDING | IN_PROGRESS | SUBMITTED. */
  status?: string | null;
  /** Real FulfillmentStateV13 aggregate on the task itself. */
  fulfillmentState?: string | null;
  submittedAt?: Date | string | null;
  evidences?: readonly ProgressEvidenceInput[] | null;
  withdrawnEvidences?: readonly ProgressEvidenceInput[] | null;
  verifications?: readonly ProgressVerificationInput[] | null;
  issues?: readonly ProgressIssueInput[] | null;
}

export interface ProgressVisitInput {
  id: string;
  plannedStart?: Date | string | null;
  checkinAt?: Date | string | null;
  checkoutAt?: Date | string | null;
  tasks?: readonly ProgressTaskInput[] | null;
}

export interface ProgressContractInput {
  id: string;
  version?: number | null;
  createdAt?: Date | string | null;
  approvedByOwnerAt?: Date | string | null;
  acceptedByProviderAt?: Date | string | null;
}

export interface ProgressReportInput {
  id: string;
  version?: number | null;
  /** Real ReportStatusV13: DRAFT | SUBMITTED | ACCEPTED (unknown stays unproven). */
  status?: string | null;
  createdAt?: Date | string | null;
  acceptedAt?: Date | string | null;
}

export interface ProgressComplaintInput {
  id: string;
  complaintNo?: string | null;
  status?: string | null;
  createdAt?: Date | string | null;
  closedAt?: Date | string | null;
}

export interface ProgressEventInput {
  id: string;
  eventType: string;
  /** Only `payload.reason` is read; the full payload is never dumped. */
  payload?: unknown;
  /** Real actor type if the caller provides it (e.g. OWNER / PROVIDER / SYSTEM). */
  actorType?: string | null;
  createdAt?: Date | string | null;
}

/**
 * Safe payment subset produced by `getOrderPayment`. `paid` is the only source
 * of truth; a non-null `paidPaymentId` alone never means paid.
 */
export interface ProgressPaymentInput {
  paid: boolean;
  simulated?: boolean;
  amountCents?: number;
  paidAt?: Date | string | null;
}

export interface OrderProgressInput {
  id: string;
  status: string;
  ownerConfirmedAt?: Date | string | null;
  providerConfirmedAt?: Date | string | null;
  providerId?: string | null;
  /** Legacy hint only; never treated as proof of payment. */
  paidPaymentId?: string | null;
  priceCents?: number | null;
  payment?: ProgressPaymentInput | null;
  contracts?: readonly ProgressContractInput[] | null;
  visitsV13?: readonly ProgressVisitInput[] | null;
  reportsV13?: readonly ProgressReportInput[] | null;
  complaints?: readonly ProgressComplaintInput[] | null;
  eventsV13?: readonly ProgressEventInput[] | null;
}

// Real FulfillmentStateV13 buckets.
const PASS_STATES = new Set(["EVIDENCE_SUPPORTED", "HUMAN_CONFIRMED"]);
const HUMAN_REVIEW_STATES = new Set(["HUMAN_REVIEW"]);
const FAIL_STATES = new Set(["INSUFFICIENT", "INCONSISTENT"]);
// SELF_REPORTED is intentionally neither pass nor fail: it is the provider's claim.
const SELF_REPORTED_STATES = new Set(["SELF_REPORTED"]);
const CLOSED_ISSUE_STATES = new Set(["RESOLVED", "CLOSED", "DISMISSED", "CANCELLED", "CANCELED"]);
const CLOSED_COMPLAINT_STATES = new Set(["CLOSED", "RESOLVED", "REJECTED", "CANCELLED", "CANCELED", "WITHDRAWN"]);
const TASK_CANCELLED_STATES = new Set(["CANCELLED", "CANCELED", "SKIPPED"]);
const STARTED_ORDER_STATES = new Set(["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"]);
const REPORTING_ORDER_STATES = new Set(["SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"]);
const FINISHED_ORDER_STATES = new Set(["COMPLETED", "ARCHIVED"]);
const CANCEL_EVENT_TYPES = new Set([
  "ORDER_STATUS_CANCELLED",
  "ORDER_CANCELLED",
  "ORDER_CANCELED",
  "ORDER_CANCELLED_BY_OWNER",
  "ORDER_CANCELLED_BY_PROVIDER",
]);
const ACTOR_LABELS: Record<string, string> = {
  OWNER: "主人", PROVIDER: "服务方", SITTER: "服务方", SYSTEM: "系统", ADMIN: "平台", AI: "系统",
};
const STATUS_LABELS: Record<string, string> = {
  DRAFT: "草稿", NEEDS_INFO: "待补充信息", PLAN_REVIEW: "方案待确认", PROVIDER_PENDING: "等待服务方接单",
  CONFIRMED: "已确认，待上门", IN_PROGRESS: "服务进行中", SUBMITTED: "服务已提交，待出报告",
  ACCEPTANCE_PENDING: "等待主人验收", COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
};

/**
 * Map a known machine action code to clear Chinese copy. Unknown codes are
 * NEVER echoed back to the owner/provider — they collapse to a neutral fallback.
 * Maps keyed both by canonical raw codes and by the well-known "recommended action"
 * strings stored on verification records.
 */
const ACTION_LABELS: Record<string, string> = {
  REQUEST_RESUBMISSION: "补充材料后重新提交",
  REQUEST_RESUBMIT: "补充材料后重新提交",
  RESUBMIT: "补充材料后重新提交",
  RESUBMISSION_REQUIRED: "补充材料后重新提交",
  HUMAN_REVIEW: "等待主人或平台复核",
  REQUEST_HUMAN_REVIEW: "等待主人或平台复核",
  NEEDS_HUMAN_REVIEW: "等待主人或平台复核",
  AWAIT_HUMAN_REVIEW: "等待主人或平台复核",
  VIEW_RESULT: "查看通过结果",
  VIEW_APPROVED_RESULT: "查看通过结果",
  VIEW_ACCEPTED: "查看通过结果",
  ACCEPTED: "查看通过结果",
  APPROVED: "查看通过结果",
  PASS: "查看通过结果",
};

function actionLabel(raw: string | null | undefined): string | null {
  const code = trimmed(raw);
  if (!code) return null;
  const mapped = ACTION_LABELS[code.toUpperCase()];
  if (mapped) return mapped;
  // Keep a real human-readable instruction; only unknown machine codes need a fallback.
  if (/[㐀-鿿]/.test(code)) return code.slice(0, 160);
  return "处理待办";
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function dedupeById<T extends { id: string }>(items: readonly T[] | null | undefined): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items ?? []) {
    if (!item || typeof item.id !== "string" || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function sortNodes(nodes: ProgressNode[]): ProgressNode[] {
  return nodes
    .map((node, index) => ({ node, index }))
    .sort((a, b) => {
      const left = a.node.at;
      const right = b.node.at;
      if (left && right) return left === right ? a.index - b.index : left < right ? -1 : 1;
      if (left) return -1;
      if (right) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.node);
}

function allTasks(order: OrderProgressInput): ProgressTaskInput[] {
  return dedupeById((order.visitsV13 ?? []).flatMap((visit) => dedupeById(visit.tasks)));
}

function latestByVersion<T extends { id: string; version?: number | null }>(items: readonly T[] | null | undefined): T | null {
  const sorted = dedupeById(items).slice().sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
  return sorted.length ? sorted[sorted.length - 1] ?? null : null;
}

function latestVerification(task: ProgressTaskInput): ProgressVerificationInput | null {
  const sorted = dedupeById(task.verifications).slice().sort((a, b) => {
    const byVersion = (a.version ?? 0) - (b.version ?? 0);
    if (byVersion !== 0) return byVersion;
    return (iso(a.createdAt) ?? "") < (iso(b.createdAt) ?? "") ? -1 : 1;
  });
  return sorted.length ? sorted[sorted.length - 1] ?? null : null;
}

function openIssues(task: ProgressTaskInput): ProgressIssueInput[] {
  return dedupeById(task.issues).filter((issue) => !CLOSED_ISSUE_STATES.has(issue.status ?? "OPEN"));
}

/** Latest fulfillment signal: prefer a verification record, else the task aggregate. */
function effectiveFulfillmentState(task: ProgressTaskInput): string | null {
  const latest = latestVerification(task);
  if (latest?.fulfillmentState) return latest.fulfillmentState;
  // A default state on an untouched planned task is not a submitted failure or pass.
  if (task.status === "PENDING" && !task.submittedAt && !(task.evidences?.length)) return null;
  if (task.fulfillmentState) return task.fulfillmentState;
  return null;
}

function trimmed(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const out = value.trim();
  return out.length ? out : null;
}

/** True when the task is awaiting a resubmission (fail state or open issue). */
function needsHumanReview(task: ProgressTaskInput): boolean {
  const state = effectiveFulfillmentState(task);
  return Boolean(state && HUMAN_REVIEW_STATES.has(state)) || openIssues(task).some(issue => issue.status === "HUMAN_REVIEW");
}

function needsCorrection(task: ProgressTaskInput): boolean {
  if (needsHumanReview(task)) return false;
  const state = effectiveFulfillmentState(task);
  if (state && FAIL_STATES.has(state)) return true;
  return openIssues(task).length > 0;
}

function evidenceNode(evidence: ProgressEvidenceInput): ProgressNode {
  return {
    id: `evidence:${evidence.id}`, phase: "task", title: evidence.withdrawnAt ? "材料已撤回" : "提交材料", state: "done", actorLabel: "服务方",
    // receivedAt (server receipt) is preferred; capturedAt is only a fallback.
    at: iso(evidence.withdrawnAt) ?? iso(evidence.receivedAt) ?? iso(evidence.capturedAt),
    summary: evidence.withdrawnAt ? `已撤回，不再参与后续核验。${trimmed(evidence.withdrawalReason) ?? ""}` : evidence.duplicateFlag ? "材料已收到（重复上传已去重）。" : "材料已收到。",
    nextAction: null, references: [{ kind: "evidence", id: evidence.id, label: "服务材料" }], children: [],
  };
}

function verificationNode(verification: ProgressVerificationInput): ProgressNode {
  const state = verification.fulfillmentState ?? null;
  const passed = state ? PASS_STATES.has(state) : false;
  const failed = state ? FAIL_STATES.has(state) : false;
  const needsHuman = state ? HUMAN_REVIEW_STATES.has(state) : false;
  const isHumanConfirmed = state === "HUMAN_CONFIRMED";
  const label = `核验记录 v${verification.version ?? 1}`;
  const reason = trimmed(verification.reason);
  // Map raw recommended-action codes to clear Chinese; never echo unknown codes.
  const recommended = actionLabel(verification.recommendedAction);

  // Build a safe summary from whitelisted fields only; never dump the payload.
  const parts: string[] = [];
  if (passed) parts.push(isHumanConfirmed ? "主人确认通过。" : "证据核验通过。");
  else if (failed) parts.push("核验未通过。");
  else if (needsHuman) parts.push("核验结果需人工判定，等待主人或平台复核。");
  else if (state && SELF_REPORTED_STATES.has(state)) parts.push("服务方已自报，等待核验。");
  else parts.push("核验结果待确认。");
  if (reason) parts.push(`原因：${reason}`);
  if (recommended && (failed || needsHuman)) parts.push(`建议：${recommended}`);

  // Resubmission states must never claim the item is resolved.
  const nextAction: string | null = failed
    ? recommended ?? "补充材料后重新提交"
    : needsHuman
      ? recommended ?? "等待主人或平台复核"
      : null;

  return {
    id: `verification:${verification.id}`, phase: "task", title: label,
    state: passed ? "done" : failed || needsHuman ? "attention" : "pending",
    actorLabel: isHumanConfirmed ? "主人" : "系统",
    at: iso(verification.createdAt),
    summary: parts.join(" "),
    nextAction,
    references: [{ kind: "verification", id: verification.id, label }], children: [],
  };
}

function issueNode(issue: ProgressIssueInput, task: ProgressTaskInput): ProgressNode {
  const closed = CLOSED_ISSUE_STATES.has(issue.status ?? "OPEN");
  const round = issue.resubmissionCount && issue.resubmissionCount > 0 ? `（第${issue.resubmissionCount}次返工）` : "";
  const reason = trimmed(issue.reason);
  // Reference the REAL task id — never the issue id masquerading as a task.
  const taskRef: ProgressReference = { kind: "task", id: task.id, label: trimmed(task.title) ?? "照护任务" };
  return {
    id: `issue:${issue.id}`, phase: "task", title: `问题记录${round}`,
    state: closed ? "done" : "attention", actorLabel: "系统", at: iso(issue.createdAt),
    summary: closed ? "问题已处理。" : reason ? `问题待处理：${reason}` : "问题待处理。",
    nextAction: closed ? null : "处理问题后重新提交材料",
    references: [taskRef], children: [],
  };
}

function buildTaskNode(task: ProgressTaskInput): ProgressNode {
  const title = trimmed(task.title) ?? "照护任务";
  const evidences = dedupeById([...(task.evidences ?? []), ...(task.withdrawnEvidences ?? [])]);
  const verifications = dedupeById(task.verifications);
  const issues = dedupeById(task.issues);
  const latest = latestVerification(task);
  const pending = openIssues(task);
  const effective = effectiveFulfillmentState(task);
  const children = sortNodes([
    ...evidences.map(evidenceNode),
    ...verifications.map(verificationNode),
    ...issues.map((issue) => issueNode(issue, task)),
  ]);

  // Actual correction needed: fail state OR any open (pending) issue. The real
  // cause gets surfaced (e.g. the INSUFFICIENT reason) instead of a vague banner.
  const correcting = needsCorrection(task);
  const latestReason = trimmed(latest?.reason) ?? trimmed(pending[0]?.reason);

  let state: ProgressNodeState;
  let summary: string;
  let nextAction: string | null = null;
  if (task.status && TASK_CANCELLED_STATES.has(task.status)) {
    state = "cancelled";
    summary = "该任务已取消。";
  } else if (correcting) {
    // Genuine correction path (INSUFFICIENT/INCONSISTENT or an open issue) -
    // show the real reason and require resubmission; never claim recovery.
    state = "attention";
    summary = latestReason ? `需要补正：${latestReason}` : "需要补正，请补交材料后重新核验。";
    nextAction = "补交材料重新核验";
  } else if (needsHumanReview(task)) {
    // Pending human decision is NOT a failure and must not be auto-resolved.
    state = "attention";
    summary = "核验结果需人工判定，等待主人或平台复核。";
    nextAction = "等待主人或平台复核";
  } else if (effective && PASS_STATES.has(effective)) {
    state = "done";
    summary = effective === "HUMAN_CONFIRMED" ? "材料已由主人确认通过。" : "材料已通过证据核验。";
    nextAction = "查看通过结果";
  } else if (effective && SELF_REPORTED_STATES.has(effective)) {
    // Provider's own claim only — not an AI/system pass.
    state = "active";
    summary = "服务方已自报完成，等待证据核验。";
  } else if (evidences.length > 0 || task.submittedAt) {
    state = "active";
    summary = "服务方已提交材料，等待核验。";
  } else {
    state = "pending";
    summary = "等待服务方提交材料。";
  }

  return {
    id: `task:${task.id}`, phase: "task", title, state, actorLabel: "服务方",
    at: iso(latest?.createdAt) ?? iso(task.submittedAt), summary,
    nextAction, references: [{ kind: "task", id: task.id, label: title }], children,
  };
}

function buildPlanNode(order: OrderProgressInput): ProgressNode | null {
  const contract = latestByVersion(order.contracts);
  const ownerDone = Boolean(order.ownerConfirmedAt ?? contract?.approvedByOwnerAt);
  const providerDone = Boolean(order.providerConfirmedAt ?? contract?.acceptedByProviderAt);
  const providerVisible = Boolean(order.providerId ?? order.providerConfirmedAt ?? contract?.acceptedByProviderAt) || STARTED_ORDER_STATES.has(order.status);
  if (!contract && !ownerDone && !providerVisible) return null;

  const children: ProgressNode[] = [];
  if (contract) {
    const label = `照护方案 v${contract.version ?? 1}`;
    children.push({
      id: `contract:${contract.id}`, phase: "plan", title: `${label}已生成`, state: "done", actorLabel: "系统",
      at: iso(contract.createdAt), summary: "方案内容已生成，供双方确认。", nextAction: null,
      references: [{ kind: "contract", id: contract.id, label }], children: [],
    });
  }
  children.push({
    id: "plan:owner-confirm", phase: "plan", title: "主人确认照护方案",
    state: ownerDone ? "done" : "active", actorLabel: "主人",
    at: iso(order.ownerConfirmedAt) ?? iso(contract?.approvedByOwnerAt),
    summary: ownerDone ? "主人已确认照护方案。" : "等待主人确认照护方案。",
    nextAction: ownerDone ? null : "确认照护方案",
    references: contract ? [{ kind: "contract", id: contract.id, label: "照护方案" }] : [], children: [],
  });
  if (providerVisible) {
    children.push({
      id: "plan:provider-accept", phase: "plan", title: "服务方接受任务",
      state: providerDone ? "done" : "active", actorLabel: "服务方",
      at: iso(order.providerConfirmedAt) ?? iso(contract?.acceptedByProviderAt),
      summary: providerDone ? "服务方已接受任务。" : "等待服务方接受任务。",
      nextAction: providerDone ? null : "等待服务方接受任务", references: [], children: [],
    });
  }
  const done = ownerDone && providerDone;
  return {
    id: "plan", phase: "plan", title: "照护方案确认", state: done ? "done" : "active", actorLabel: "双方",
    at: done ? iso(order.providerConfirmedAt) ?? iso(contract?.acceptedByProviderAt) : null,
    summary: done ? "双方已确认照护方案。" : "照护方案需要双方确认。",
    nextAction: done ? null : ownerDone ? "等待服务方接受任务" : "确认照护方案",
    references: contract ? [{ kind: "contract", id: contract.id, label: "照护方案" }] : [],
    children: sortNodes(children),
  };
}

function buildVisitNode(visit: ProgressVisitInput, order: OrderProgressInput, index: number, total: number): ProgressNode {
  const checkinAt = iso(visit.checkinAt);
  const checkoutAt = iso(visit.checkoutAt);
  const tasks = dedupeById(visit.tasks).slice().sort((a, b) => (a.sequenceNo ?? 0) - (b.sequenceNo ?? 0));
  const children: ProgressNode[] = [];
  if (checkinAt) {
    children.push({
      id: `visit:${visit.id}:checkin`, phase: "visit", title: "已到达并开始服务", state: "done",
      actorLabel: "服务方", at: checkinAt, summary: "服务方已签到并开始本次服务。",
      nextAction: null, references: [], children: [],
    });
  }
  for (const task of tasks) children.push(buildTaskNode(task));

  const state: ProgressNodeState = checkoutAt ? "done" : checkinAt ? "active" : STARTED_ORDER_STATES.has(order.status) ? "active" : "pending";
  // A pending visit has no real arrival time; never pretend plannedStart was an arrival.
  const nodeAt = checkinAt;
  return {
    id: `visit:${visit.id}`, phase: "visit", title: total > 1 ? `第${index + 1}次上门服务` : "上门服务", state,
    actorLabel: "服务方", at: nodeAt,
    summary: checkoutAt ? "本次上门服务已签退。" : checkinAt ? "服务进行中。" : "等待服务方上门。",
    nextAction: null, references: [], children: sortNodes(children),
  };
}

function latestCheckout(order: OrderProgressInput): { id: string; at: string } | null {
  let best: { id: string; at: string } | null = null;
  for (const visit of dedupeById(order.visitsV13)) {
    const at = iso(visit.checkoutAt);
    if (!at) continue;
    if (!best || at > best.at) best = { id: visit.id, at };
  }
  return best;
}

function latestAcceptedReport(reports: readonly ProgressReportInput[] | null | undefined): ProgressReportInput | null {
  const accepted = dedupeById(reports).filter((item) => item.status === "ACCEPTED" || Boolean(item.acceptedAt));
  return latestByVersion(accepted);
}

function buildReportNode(order: OrderProgressInput): ProgressNode | null {
  const latest = latestByVersion(order.reportsV13);
  const acceptedReport = latestAcceptedReport(order.reportsV13);
  const report = acceptedReport ?? latest;
  const checkout = latestCheckout(order);
  if (!report && !checkout && !REPORTING_ORDER_STATES.has(order.status)) return null;

  const reportTitle = `服务报告${report?.version ? ` v${report.version}` : ""}`;
  const reportStatus = report?.status ?? null;
  const isDraft = reportStatus === "DRAFT";
  const acceptedAt = report ? iso(report.acceptedAt) : null;
  const children: ProgressNode[] = [];
  if (report) {
    let reportState: ProgressNodeState = "active";
    let reportSummary = "服务方已提交服务报告。";
    if (isDraft) {
      reportState = "active";
      reportSummary = "服务方正在生成报告草稿，尚未提交给主人。";
    } else if (acceptedAt) {
      reportState = "done";
      reportSummary = "主人已确认服务报告。";
    }
    children.push({
      id: `report:${report.id}`, phase: "report", title: reportTitle, state: reportState, actorLabel: "服务方",
      at: iso(report.createdAt), summary: reportSummary, nextAction: null,
      references: [{ kind: "report", id: report.id, label: reportTitle }], children: [],
    });
  }
  if (acceptedReport && latest && latest.id !== acceptedReport.id) {
    const correctionTitle = `服务报告${latest.version ? ` v${latest.version}` : ""}（更正版）`;
    children.push({
      id: `report:${latest.id}`, phase: "report", title: correctionTitle, state: "done", actorLabel: "平台",
      at: iso(latest.createdAt), summary: "平台已生成新版本更正说明，原验收报告保留。", nextAction: null,
      references: [{ kind: "report", id: latest.id, label: correctionTitle }], children: [],
    });
  }
  if (checkout) {
    children.push({
      id: `visit:${checkout.id}:checkout`, phase: "report", title: "服务签退", state: "done", actorLabel: "服务方",
      at: checkout.at, summary: "服务方已完成签退。", nextAction: null, references: [], children: [],
    });
  }
  // Owner acceptance only becomes actionable once a real (non-draft) report exists.
  if (report && !isDraft) {
    children.push({
      id: `report:${report.id}:accept`, phase: "report", title: "主人验收报告",
      state: acceptedAt ? "done" : "active", actorLabel: "主人", at: acceptedAt,
      summary: acceptedAt ? "主人已确认服务报告。" : "等待主人确认服务报告。",
      nextAction: acceptedAt ? null : "确认服务报告",
      references: [{ kind: "report", id: report.id, label: reportTitle }], children: [],
    });
  }

  const accepted = Boolean(acceptedAt);
  const reportNodeState: ProgressNodeState = accepted ? "done" : report || checkout ? "active" : "pending";
  const parentSummary = accepted
    ? "服务报告已由主人验收。"
    : isDraft
      ? "服务报告草稿已生成，尚未提交给主人。"
      : report
        ? "服务报告已提交，等待主人验收。"
        : "尚未提交服务报告。";
  const parentNext: string | null = accepted ? null : isDraft ? "等待服务方提交服务报告" : report ? "确认服务报告" : "等待服务方提交服务报告";
  return {
    id: "report", phase: "report", title: "服务报告与签退",
    state: reportNodeState, actorLabel: "服务方",
    at: iso(report?.createdAt) ?? checkout?.at ?? null,
    summary: parentSummary, nextAction: parentNext,
    references: report ? [{ kind: "report", id: report.id, label: reportTitle }] : [],
    children: sortNodes(children),
  };
}

function isPaid(order: OrderProgressInput): boolean {
  // Payment is settled ONLY by payment.paid === true; paidPaymentId alone is a hint, not proof.
  return order.payment?.paid === true;
}

function buildPaymentNode(order: OrderProgressInput): ProgressNode | null {
  if (order.priceCents == null && !order.payment) return null;
  const paid = isPaid(order);
  const finished = FINISHED_ORDER_STATES.has(order.status);
  const paidAt = iso(order.payment?.paidAt);
  const amountCents = order.payment?.amountCents ?? order.priceCents ?? null;
  const amountText = amountCents != null ? `¥${(amountCents / 100).toFixed(2)}` : null;

  // Before the order is finished we never demand early payment.
  const paymentNext: string | null = paid ? null : finished ? "完成模拟钱包支付" : null;

  return {
    id: "payment", phase: "payment", title: "钱包支付（模拟）",
    state: paid ? "done" : finished ? "attention" : "pending", actorLabel: "主人", at: paidAt,
    summary: paid
      ? `模拟钱包支付已完成${amountText ? `（${amountText}）` : ""}，不涉及真实资金。`
      : finished
        ? "订单已完成，模拟钱包支付仍未完成。"
        : "尚未完成模拟钱包支付。",
    nextAction: paymentNext,
    references: [], children: [],
  };
}

function buildComplaintNode(complaint: ProgressComplaintInput): ProgressNode {
  const closed = CLOSED_COMPLAINT_STATES.has(complaint.status ?? "SUBMITTED");
  const label = complaint.complaintNo ? `售后投诉 ${complaint.complaintNo}` : "售后投诉";
  return {
    id: `complaint:${complaint.id}`, phase: "aftersales", title: label,
    state: closed ? "done" : "active", actorLabel: "平台",
    at: iso(complaint.closedAt) ?? iso(complaint.createdAt),
    summary: closed ? "售后投诉已结束。" : "售后投诉处理中。",
    nextAction: closed ? null : "等待售后处理结果",
    references: [{ kind: "complaint", id: complaint.id, label }], children: [],
  };
}

function buildCancellationNode(order: OrderProgressInput): ProgressNode {
  const events = dedupeById(order.eventsV13)
    .filter((event) => CANCEL_EVENT_TYPES.has(event.eventType))
    .sort((a, b) => (iso(a.createdAt) ?? "") < (iso(b.createdAt) ?? "") ? -1 : 1);
  const reasonOf = (event: ProgressEventInput | undefined): string | null => {
    if (!event?.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return null;
    const raw = (event.payload as Record<string, unknown>).reason;
    return trimmed(typeof raw === "string" ? raw : null);
  };
  const first = events[0];
  // Prefer the cancellation event carrying an explicit reason (e.g. ORDER_CANCELLED)
  // over an earlier bare ORDER_STATUS_CANCELLED transition record.
  const detailed = [...events].reverse().find((event) => reasonOf(event) !== null) ?? first;
  const at = detailed ? iso(detailed.createdAt) : first ? iso(first.createdAt) : null;
  const reason = reasonOf(detailed);
  const actorType = detailed ? trimmed(detailed.actorType) : first ? trimmed(first.actorType) : null;
  const actorLabel = actorType ? ACTOR_LABELS[actorType.toUpperCase()] ?? "系统" : "系统";
  return {
    id: "cancelled", phase: "cancelled", title: "订单已取消", state: "cancelled", actorLabel,
    at,
    summary: reason ? `该订单已取消：${reason}` : "该订单已取消，未执行的环节不再推进。",
    nextAction: null, references: [], children: [],
  };
}

function freezePending(node: ProgressNode): ProgressNode {
  return {
    ...node,
    state: node.state === "pending" || node.state === "active" ? "cancelled" : node.state,
    nextAction: null,
    children: node.children.map(freezePending),
  };
}

/** True when there's an open (pending) complaint that itself deserves aftersales attention. */
function hasPendingComplaint(order: OrderProgressInput): boolean {
  return dedupeById(order.complaints).some((item) => !CLOSED_COMPLAINT_STATES.has(item.status ?? "SUBMITTED"));
}

function nextActionFor(order: OrderProgressInput): string | null {
  if (hasPendingComplaint(order)) return "等待售后处理结果";
  if (order.status === "CANCELLED") return null;
  const tasks = allTasks(order);
  // An open correction takes priority over an open complaint because it is the
  // active verification blocker on a live task.
  if (tasks.some((task) => needsCorrection(task))) return "补充材料后重新提交";
  // A pending human review must not be silently ignored nor assumed resolved.
  if (tasks.some(needsHumanReview)) return "等待主人或平台复核";
  const acceptedReport = latestAcceptedReport(order.reportsV13);
  const report = acceptedReport ?? latestByVersion(order.reportsV13);
  const reportStatus = report?.status ?? null;
  if (report && !report.acceptedAt && reportStatus !== "ACCEPTED" && reportStatus !== "DRAFT") return "确认服务报告";

  if (FINISHED_ORDER_STATES.has(order.status)) {
    if (order.priceCents != null && !isPaid(order)) return "完成模拟钱包支付";
    return null;
  }
  const contract = latestByVersion(order.contracts);
  if (!(order.ownerConfirmedAt ?? contract?.approvedByOwnerAt)) return "确认照护方案";
  if (!(order.providerConfirmedAt ?? contract?.acceptedByProviderAt) && !STARTED_ORDER_STATES.has(order.status)) return "等待服务方接受任务";
  return null;
}

export function buildOrderProgress(order: OrderProgressInput): OrderProgress {
  const visits = dedupeById(order.visitsV13);
  const nodes: ProgressNode[] = [];
  const plan = buildPlanNode(order);
  if (plan) nodes.push(plan);
  visits.forEach((visit, index) => nodes.push(buildVisitNode(visit, order, index, visits.length)));
  const report = buildReportNode(order);
  if (report) nodes.push(report);
  const payment = buildPaymentNode(order);
  if (payment) nodes.push(payment);
  nodes.push(...sortNodes(dedupeById(order.complaints).map(buildComplaintNode)));

  const cancelled = order.status === "CANCELLED";
  // Keep an open complaint actionable even when the order itself was cancelled:
  // a pending refund dispute must still surface an aftersales branch.
  const aftersales = nodes.filter((node) => node.phase === "aftersales");
  const rest = nodes.filter((node) => node.phase !== "aftersales");
  const frozen = cancelled ? rest.map(freezePending) : rest;
  const finalNodes = cancelled ? [...frozen, buildCancellationNode(order), ...aftersales] : nodes;
  return {
    orderId: order.id,
    status: order.status,
    currentLabel: STATUS_LABELS[order.status] ?? "处理中",
    nextAction: nextActionFor(order),
    nodes: finalNodes,
  };
}
