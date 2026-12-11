import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { AdminAuthError } from "./auth";
import { recordAdminAction } from "./audit";
import { decideReviewApplication, type ReviewChecklist } from "./reviews";
import { executeAdminTaskReverify } from "./task-reverify";
import { correctFulfillmentReportForAdmin, withdrawEvidenceForAdmin } from "@/server/orders/fulfillment";
import { patchAdminUser } from "./pets-users";
import { reviewKnowledgeCard, createVetCard } from "@/server/knowledge/store";

export type ManagedActionField = { key: string; label: string; type: "text" | "textarea" | "number" | "datetime-local" | "select" | "json"; required?: boolean; options?: { value: string; label: string }[] };
export type ManagedActionDescriptor = { key: string; label: string; description: string; fields: ManagedActionField[]; href?: string };
export type ManagedActionActor = { id: string; role: "SUPER" };
export type ManagedActionInput = { action: string; data: Record<string, unknown>; reason: string; idempotencyKey: string; expectedRevision?: number };
export type ManagedActionResult = { id: string; resource: string; operationId: string; message: string };

type Db = typeof prisma | Prisma.TransactionClient;

const KEY_RE = /^[A-Za-z0-9_:\-]{8,100}$/;
const REASON_MIN = 3;
const REASON_MAX = 500;

function fail(code: "NOT_FOUND" | "CONFLICT" | "INVALID_INPUT" | "FORBIDDEN", message: string): never {
  throw new V5ApiError(code, message, code === "NOT_FOUND" ? 404 : code === "FORBIDDEN" ? 403 : code === "INVALID_INPUT" ? 400 : 409);
}
function unsupported(): never { fail("INVALID_INPUT", "该管理资源不支持此动作"); }
function readReason(input: ManagedActionInput): string {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) fail("INVALID_INPUT", "请填写 3～500 字的操作原因");
  return reason;
}
function readKey(input: ManagedActionInput): string {
  if (!KEY_RE.test(input.idempotencyKey)) fail("INVALID_INPUT", "请提供有效的幂等编号（8～100 位字母数字）");
  return input.idempotencyKey;
}
function str(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== "string" || !value.trim()) fail("INVALID_INPUT", `请填写 ${key}`);
  return value.trim();
}
function optStr(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) fail("INVALID_INPUT", `${key} 必须是文本`);
  return value.trim();
}
function dateStr(data: Record<string, unknown>, key: string): Date {
  const value = data[key];
  if (typeof value !== "string" || !value.trim()) fail("INVALID_INPUT", `请填写 ${key}`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) fail("INVALID_INPUT", `${key} 日期格式无效`);
  return parsed;
}
function integerCents(data: Record<string, unknown>, key: string): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value)) fail("INVALID_INPUT", `${key} 必须是整数分`);
  if (value === 0) fail("INVALID_INPUT", `${key} 不能为 0`);
  return value;
}
function versionNum(data: Record<string, unknown>, key: string): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) fail("INVALID_INPUT", `${key} 必须是正整数`);
  return value;
}
function jsonObj(data: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = data[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_INPUT", `${key} 必须是 JSON 对象`);
  return value as Record<string, unknown>;
}
function canonical(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return JSON.stringify(value);
  const record = value as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(Object.keys(record).sort().map((k) => [k, record[k]])));
}
function requireDomainRevision(input: ManagedActionInput, current: number, label: string): number {
  if (input.expectedRevision === undefined) fail("INVALID_INPUT", `${label}缺少 expectedRevision，请刷新后重试`);
  if (input.expectedRevision !== current) fail("CONFLICT", `${label}最新版本为 ${current}，提交的是 ${input.expectedRevision}，请刷新后重试`);
  return current;
}

// ==== describeManagedActions ====

const REVIEW_CHECKLIST: ManagedActionField[] = [
  { key: "profile", label: "基本资料", type: "select", required: true, options: [{ value: "true", label: "已核对" }, { value: "false", label: "未核对" }] },
  { key: "location", label: "出发点与半径", type: "select", required: true, options: [{ value: "true", label: "已核对" }, { value: "false", label: "未核对" }] },
  { key: "pricing", label: "阶梯报价", type: "select", required: true, options: [{ value: "true", label: "已核对" }, { value: "false", label: "未核对" }] },
  { key: "health", label: "有效体检报告", type: "select", required: true, options: [{ value: "true", label: "已核对" }, { value: "false", label: "未核对" }] },
  { key: "experience", label: "经验说明", type: "select", required: true, options: [{ value: "true", label: "已核对" }, { value: "false", label: "未核对" }] },
  { key: "history", label: "履历与投诉", type: "select", required: true, options: [{ value: "true", label: "已核对" }, { value: "false", label: "未核对" }] },
];

const CONTRACT_FIELDS: ManagedActionField[] = [
  { key: "content", label: "契约内容 JSON（tasks/checks 结构严格按现有 schema）", type: "json", required: true },
  { key: "requiredEvidence", label: "必需证据代码数组", type: "json", required: true },
  { key: "verificationQuestions", label: "核验题数组", type: "json", required: true },
];

const REPORT_FIELDS: ManagedActionField[] = [
  { key: "summary", label: "新版本摘要（3～120 字）", type: "textarea", required: true },
  { key: "expectedLatestVersion", label: "期望的当前最新版本号（CAS）", type: "number", required: true },
];

const WALLET_ADJUST_FIELDS: ManagedActionField[] = [
  { key: "amountCents", label: "调账金额（整数分，正=加分，负=扣分，不能为 0）", type: "number", required: true },
];

function actionsByResource(resource: string, id: string): ManagedActionDescriptor[] {
  switch (resource) {
    case "provider-applications": return [
      { key: "REVIEW_REQUEST_MORE", label: "退回补充材料", description: "将申请置为 needs_more_info，必须填写原因；写审核日志与后台审计。", fields: [{ key: "reason", label: "退回原因", type: "textarea", required: true }] },
      { key: "REVIEW_REJECT", label: "不通过", description: "将申请置为 rejected，必须填写原因。", fields: [{ key: "reason", label: "不通过原因", type: "textarea", required: true }] },
      { key: "REVIEW_APPROVE", label: "通过审核", description: "走 decideReviewApplication 真实审核；缺材料或清单未确认时会被原服务拒绝。", fields: REVIEW_CHECKLIST },
    ];
    case "providers": return [
      { key: "OPEN_APPLICATION_REVIEW", label: "打开申请审核链接", description: "跳转到申请审核页面，由申请审核流程处理资质决定；本模块不改服务者 state 字段。", fields: [], href: `/admin/reviews` },
    ];
    case "contracts": return [
      { key: "CREATE_DRAFT_VERSION", label: "从不生效版本生成新草案", description: "仅当订单处于 DRAFT/NEEDS_INFO/PLAN_REVIEW 且无生效协议或已验收报告时可用；管理员身份写入契约事件与审计，但不代替主人确认。", fields: CONTRACT_FIELDS },
    ];
    case "visits": return [
      { key: "UPDATE_PLAN", label: "维护计划签到/签退时间", description: "仅在 checkinAt 为空时更新 plannedStart/plannedEnd；不改 actual 签到签退，不删除真实到访。删除请走整单清理。", fields: [
        { key: "plannedStart", label: "计划签到（UTC）", type: "datetime-local", required: true },
        { key: "plannedEnd", label: "计划签退（UTC）", type: "datetime-local", required: true },
      ] },
    ];
    case "tasks": return [
      { key: "UPDATE_DISPLAY", label: "改任务标题", description: "仅改 title；不改 instruction/status/fulfillment，原值写入 OrderEvent。追加/删任务请走协议新版本与订单整单清理。", fields: [{ key: "title", label: "新任务标题（≤80）", type: "text", required: true }] },
    ];
    case "evidences": return [
      { key: "WITHDRAW", label: "撤回错图", description: "调用 withdrawEvidenceForAdmin 真实撤回，保留原件与水印图。补材料请走专用上传 endpoint。", fields: [{ key: "reason", label: "撤回原因", type: "textarea", required: true }] },
    ];
    case "verifications": return [
      { key: "REVERIFY", label: "重新核验该任务", description: "调用 executeAdminTaskReverify 真实执行；本模块不直接写入 fulfillmentState，也不删除原核验。删除请走整单清理。", fields: [
        { key: "orderId", label: "订单号", type: "text", required: true },
        { key: "taskId", label: "任务号", type: "text", required: true },
        { key: "reason", label: "重验原因（3～500 字）", type: "textarea", required: true },
      ] },
    ];
    case "reports": return [
      { key: "CORRECT_VERSION", label: "生成更正版本", description: "调用 correctFulfillmentReportForAdmin 新建 DRAFT 版本，保留已验收历史；以 owner 验收为准，本模块不代替主人验收。", fields: REPORT_FIELDS },
    ];
    case "complaints": return [
      { key: "OPEN_CASE", label: "打开客服处理页", description: "进入客服领域处理入口；本模块不拷贝投诉原文、不改 status。", fields: [], href: `/admin/complaints/${id}` },
    ];
    case "wallet-entries": return [
      { key: "ADJUST", label: "模拟调账（新建流水，不改原流水）", description: "按此流水所属用户调用 patchAdminUser 新建 ADMIN_ADJUSTMENT 模拟流水；不改原 entry。", fields: WALLET_ADJUST_FIELDS },
    ];
    case "users": return [
      { key: "ADJUST", label: "模拟调账", description: "调用 patchAdminUser 新建 ADMIN_ADJUSTMENT 模拟流水；不替代真实支付。", fields: WALLET_ADJUST_FIELDS },
    ];
    case "knowledge-cards": return [
      { key: "CREATE", label: "新建已审核卡片", description: "调用 createVetCard 立即生效并写 KnowledgeReview；id 不能与已有重复。", fields: [
        { key: "card", label: "卡片内容（含 id/library/item/reason/sources/entities）", type: "json", required: true },
        { key: "note", label: "审核备注", type: "textarea" },
      ] },
      { key: "REVISE", label: "改写后通过", description: "调用 reviewKnowledgeCard REVISE，版本 +1；不改写原审核历史。", fields: [
        { key: "card", label: "改写内容（可含被改字段）", type: "json", required: true },
        { key: "note", label: "审核备注", type: "textarea" },
      ] },
      { key: "RETIRE", label: "下线卡片", description: "调用 reviewKnowledgeCard RETIRE，保留历史审核。", fields: [{ key: "note", label: "下线说明", type: "textarea" }] },
    ];
    case "payment-orders": return [
      { key: "OPEN_BUSINESS_ORDER", label: "查看业务订单", description: "本期未接真实支付，仅提供业务订单查询入口；不伪造付款、不删除已发生支付。", fields: [], href: `/admin/data?resource=orders` },
    ];
    case "admin-audit": return [
      { key: "EXPLAIN_EVIDENCE_CHAIN", label: "打开关联订单证据链", description: "审计只读；不提供修改/删除审计的按钮，只引导到订单证据链查询。", fields: [], href: `/admin/data?resource=orders` },
    ];
    case "postcards":
    case "moments":
    case "voices":
    case "pocket-assets":
    case "pocket-twins": return [{ key: "OPEN_CONTENT", label: "内容管理入口", description: "内容类 CRUD 由 managed-content 模块负责；本模块仅提供业务定位链接。", fields: [], href: `/admin/data?resource=${resource}&recordId=${id}` }];
    case "orders":
    case "pets":
    case "addresses":
    case "conversations": return [{ key: "OPEN_RECORD", label: "打开记录详情", description: "该资源无专用领域动作；通用 CRUD 由 data-manager 受控接口负责，此处仅提供只读定位链接。", fields: [], href: `/admin/data?resource=${resource}&recordId=${id}` }];
    default: return [];
  }
}

async function assertResourceRecord(resource: string, id: string, db: Db = prisma) {
  switch (resource) {
    case "provider-applications": {
      const row = await db.providerApplication.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "服务者申请不存在");
      return;
    }
    case "providers": {
      const row = await db.providerProfile.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "服务者不存在");
      return;
    }
    case "contracts": {
      const row = await db.careContractV13.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "契约不存在");
      return;
    }
    case "visits": {
      const row = await db.visitV13.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "上门记录不存在");
      return;
    }
    case "tasks": {
      const row = await db.taskV13.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "任务不存在");
      return;
    }
    case "evidences": {
      const row = await db.evidenceV13.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "证据不存在");
      return;
    }
    case "verifications": {
      const row = await db.verificationV13.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "核验记录不存在");
      return;
    }
    case "reports": {
      const row = await db.reportV13.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "报告不存在");
      return;
    }
    case "complaints": {
      const row = await db.complaint.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "投诉不存在");
      return;
    }
    case "wallet-entries": {
      const row = await db.walletEntry.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "模拟流水不存在");
      return;
    }
    case "users": {
      const row = await db.user.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "用户不存在");
      return;
    }
    case "pets": {
      const row = await db.pet.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "宠物不存在");
      return;
    }
    case "addresses": {
      const row = await db.serviceAddress.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "服务地址不存在");
      return;
    }
    case "conversations": {
      const row = await db.agentSession.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "对话会话不存在");
      return;
    }
    case "orders": {
      const row = await db.order.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "订单不存在");
      return;
    }
    case "knowledge-cards": {
      const row = await db.knowledgeCard.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "知识卡片不存在");
      return;
    }
    case "payment-orders": {
      // 仅当项目已配置时才按 (projectId, id) 校验真实存在，避免未接支付时误判。
      if (!process.env.PAYMENT_PROJECT_ID) return;
      const row = await db.paymentOrder.findUnique({ where: { projectId_id: { projectId: process.env.PAYMENT_PROJECT_ID, id } }, select: { id: true } }).catch(() => null);
      if (!row) fail("NOT_FOUND", "支付单不存在");
      return;
    }
    case "admin-audit": {
      const row = await db.adminActionLog.findUnique({ where: { id }, select: { id: true } });
      if (!row) fail("NOT_FOUND", "管理日志不存在");
      return;
    }
    case "postcards":
    case "moments":
    case "voices":
    case "pocket-assets":
    case "pocket-twins":
      return;
    default: fail("NOT_FOUND", "管理资源不存在");
  }
}

export async function describeManagedActions(
  actor: { id: string; role: "SUPER" },
  resource: string,
  id: string,
): Promise<{ actions: ManagedActionDescriptor[]; expectedRevision?: number }> {
  if (actor.role !== "SUPER") fail("FORBIDDEN", "只有超级管理员可以使用领域动作");
  const admin = await prisma.adminAccount.findUnique({ where: { id: actor.id }, select: { id: true, status: true, role: true } });
  if (!admin || admin.status !== "ACTIVE" || admin.role !== "SUPER") throw new AdminAuthError("FORBIDDEN", "当前后台账号未激活或不是超级管理员", 403);
  // knowledge-cards CREATE 允许目标 id 尚不存在；其余资源必须存在真实记录。
  if (!(resource === "knowledge-cards" && id === "new")) {
    await assertResourceRecord(resource, id);
  }
  const domainRevision = await readDomainExpectedRevision(resource, id);
  const actions = actionsByResource(resource, id);
  return domainRevision === undefined ? { actions } : { actions, expectedRevision: domainRevision };
}

// 领域动作的 CAS 依据是领域版本（ProviderApplication.version / CareContractV13.version），
// 而不是 UI 的 ManagedRecordState.revision（通常为 0）。这里把真实领域版本下发给客户端，
// 客户端单独保存并在提交时回传 expectedRevision。
async function readDomainExpectedRevision(resource: string, id: string): Promise<number | undefined> {
  switch (resource) {
    case "provider-applications": {
      const row = await prisma.providerApplication.findUnique({ where: { id }, select: { version: true } });
      return row ? row.version : undefined;
    }
    case "contracts": {
      const row = await prisma.careContractV13.findUnique({ where: { id }, select: { version: true } });
      return row ? row.version : undefined;
    }
    default:
      return undefined;
  }
}

// ==== executeManagedAction ====

async function checkActive(actor: ManagedActionActor) {
  if (actor.role !== "SUPER") fail("FORBIDDEN", "只有超级管理员可以执行领域动作");
  const admin = await prisma.adminAccount.findUnique({ where: { id: actor.id }, select: { id: true, status: true, role: true } });
  if (!admin || admin.status !== "ACTIVE" || admin.role !== "SUPER") throw new AdminAuthError("FORBIDDEN", "当前后台账号未激活或不是超级管理员", 403);
}

function mapReviewChecklist(data: Record<string, unknown>): ReviewChecklist {
  const keys: (keyof ReviewChecklist)[] = ["profile", "location", "pricing", "health", "experience", "history"];
  const result = {} as ReviewChecklist;
  for (const key of keys) {
    const value = data[key];
    if (value !== "true" && value !== true) fail("INVALID_INPUT", `审核清单需逐项确认：${key}`);
    result[key] = true;
  }
  return result;
}

async function runMultiStatementJob(
  kind: string,
  actor: ManagedActionActor,
  resource: string,
  id: string,
  input: ManagedActionInput,
  fingerprint: Record<string, unknown>,
  exec: (opId: string) => Promise<{ resultId: string; message: string }>,
): Promise<ManagedActionResult> {
  const fingerprintJson = JSON.parse(JSON.stringify(fingerprint)) as Prisma.InputJsonValue;
  // Use DataMaintenanceJob only for PREVIEW→EXECUTING→SUCCEEDED arbitration and idempotency;
  // actual domain work runs outside the transaction to avoid nested locks.
  const jobKey = `${kind}:${createHash("sha256").update(JSON.stringify([actor.id, input.idempotencyKey])).digest("hex")}`;
  const lease = randomUUID();
  const claim = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${jobKey}))`;
    const prior = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
    if (prior) {
      if (prior.kind !== kind || prior.createdByAdminId !== actor.id || canonical(prior.input) !== canonical(fingerprint)) {
        fail("CONFLICT", "该幂等编号已用于不同的领域动作");
      }
      if (typeof (prior.result as Record<string, unknown> | null)?.operationId === "string") {
        const result = prior.result as { operationId: string; resultId?: string; message?: string };
        return { replay: { id: typeof result.resultId === "string" ? result.resultId : id, resource, operationId: result.operationId, message: typeof result.message === "string" ? result.message : "操作已完成" } }; }
      if (prior.status === "EXECUTING" && Date.now() - prior.updatedAt.getTime() < 10 * 60 * 1000) fail("CONFLICT", "该操作正在进行，请稍后刷新");
      if (!["EXECUTING", "FAILED", "PREVIEW"].includes(prior.status)) fail("CONFLICT", "该请求记录状态无法恢复");
    }
    const job = prior
      ? await tx.dataMaintenanceJob.update({ where: { id: prior.id }, data: { status: "EXECUTING", preview: { lease: lease, startedAt: new Date().toISOString() }, result: Prisma.DbNull } })
      : await tx.dataMaintenanceJob.create({ data: { kind, status: "EXECUTING", createdByAdminId: actor.id, requestKey: jobKey, input: fingerprintJson, preview: { lease: lease, startedAt: new Date().toISOString() } } });
    const startedDetail = JSON.parse(JSON.stringify({ jobId: job.id, reason: input.reason, fingerprint })) as Prisma.InputJsonValue;
    await recordAdminAction({ adminId: actor.id, action: `${kind}_STARTED`, targetType: resource.toUpperCase(), targetId: id, detail: startedDetail }, tx);
    return { replay: null, jobId: job.id };
  });
  if (claim.replay) return claim.replay;
  let outcome: { resultId: string; message: string };
  try {
    outcome = await exec(claim.jobId);
  } catch (error) {
    await prisma.$transaction(async (tx) => {
      const changed = await tx.dataMaintenanceJob.updateMany({ where: { id: claim.jobId, status: "EXECUTING", preview: { path: ["lease"], equals: lease } }, data: { status: "FAILED", result: { error: error instanceof Error ? error.message : "操作失败" } } });
      if (changed.count) await recordAdminAction({ adminId: actor.id, action: `${kind}_FAILED`, targetType: resource.toUpperCase(), targetId: id, detail: { jobId: claim.jobId, reason: input.reason, error: error instanceof Error ? error.message : "操作失败" } }, tx);
    });
    throw error;
  }
  const operationId = `op_${randomUUID()}`;
  const result = { operationId, resultId: outcome.resultId, message: outcome.message };
  const committed = await prisma.$transaction(async (tx) => {
    const changed = await tx.dataMaintenanceJob.updateMany({ where: { id: claim.jobId, status: "EXECUTING", preview: { path: ["lease"], equals: lease } }, data: { status: "SUCCEEDED", result: result as Prisma.InputJsonValue } });
    if (!changed.count) return false;
    await recordAdminAction({ adminId: actor.id, action: `${kind}_COMPLETED`, targetType: resource.toUpperCase(), targetId: id, detail: { jobId: claim.jobId, reason: input.reason, operationId, resultId: outcome.resultId } }, tx);
    return true;
  });
  if (!committed) fail("CONFLICT", "执行记录已由另一轮恢复接管，请刷新结果");
  return { id: outcome.resultId, resource, operationId, message: outcome.message };
}

async function executeProviderApplication(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  const application = await prisma.providerApplication.findUnique({ where: { id }, select: { id: true, version: true, status: true } });
  if (!application) fail("NOT_FOUND", "服务者申请不存在");
  const reason = typeof input.data.reason === "string" ? input.data.reason.trim() : input.reason;
  if (!reason) fail("INVALID_INPUT", "请填写审核原因");
  // 领域版本 CAS：只有拿到真实 ProviderApplication.version（>=1）才进入审核；
  // 允许调用方显式传入 expectedRevision（例如 REVIEW_APPROVE 用 1），但必须与库内版本一致。
  const version = requireDomainRevision(input, application.version, "服务者申请");
  const map: Record<string, "APPROVE" | "REQUEST_MORE" | "REJECT"> = { REVIEW_APPROVE: "APPROVE", REVIEW_REQUEST_MORE: "REQUEST_MORE", REVIEW_REJECT: "REJECT" };
  const decision = map[input.action];
  if (!decision) unsupported();
  const checklist = decision === "APPROVE" ? mapReviewChecklist(input.data) : { profile: false, location: false, pricing: false, health: false, experience: false, history: false };
  await decideReviewApplication({ applicationId: id, adminId: actor.id, action: decision, version, checklist, reason, idempotencyKey: input.idempotencyKey });
  return { id, resource: "provider-applications", operationId: `op_${input.idempotencyKey.slice(0, 32)}`, message: decision === "APPROVE" ? "审核已通过" : decision === "REQUEST_MORE" ? "已退回补充材料" : "已不通过" };
}

async function executeContract(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "CREATE_DRAFT_VERSION") unsupported();
  const reason = readReason(input);
  const content = jsonObj(input.data, "content");
  const requiredEvidence = Array.isArray(input.data.requiredEvidence) ? input.data.requiredEvidence : [] as unknown[];
  const verificationQuestions = Array.isArray(input.data.verificationQuestions) ? input.data.verificationQuestions : [] as unknown[];
  const contractHash = createHash("sha256").update(canonical(content)).digest("hex");
  const contract = await prisma.careContractV13.findUnique({ where: { id }, include: { order: { select: { id: true, status: true, ownerId: true } } } });
  if (!contract) fail("NOT_FOUND", "契约不存在");
  // 客户端必须提供基于所选中契约真实版本的 expectedRevision；
  // 否则可能用最新版本去批准旧内容。这里先做一次前期一致性校验，事务内再做 CAS。
  const selectedVersion = requireDomainRevision(input, contract.version, "契约");
  const order = contract.order;
  if (!["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(order.status)) fail("CONFLICT", `订单处于 ${order.status}，不能新建契约草案`);
  const [activeContract, acceptedReport] = await Promise.all([
    prisma.careContractV13.count({ where: { orderId: order.id, approvalStatus: "ACTIVE" } }),
    prisma.reportV13.count({ where: { orderId: order.id, status: "ACCEPTED" } }),
  ]);
  if (activeContract) fail("CONFLICT", "存在生效协议，不能在此新建草案；请联系主人或走协议版本修订入口");
  if (acceptedReport) fail("CONFLICT", "报告已验收，不能新建契约草案");
  return runMultiStatementJob("ADMIN_CONTRACT_DRAFT", actor, "contracts", id, { ...input, reason, expectedRevision: selectedVersion }, { orderId: order.id, contractId: id, content, requiredEvidence, verificationQuestions, contractHash, expectedRevision: selectedVersion }, async (opId) => {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-contract:${order.id}`}))`;
      const latest = await tx.careContractV13.findFirst({ where: { orderId: order.id }, orderBy: { version: "desc" }, select: { version: true } });
      if ((latest?.version ?? 0) !== selectedVersion) fail("CONFLICT", `契约最新版本已变为 ${latest?.version ?? 0}，提交的是 ${selectedVersion}，请刷新后重试`);
      const nextVersion = (latest?.version ?? 0) + 1;
      const created = await tx.careContractV13.create({ data: { orderId: order.id, version: nextVersion, content: content as Prisma.InputJsonValue, requiredEvidence: requiredEvidence as unknown as Prisma.InputJsonValue, verificationQuestions: verificationQuestions as unknown as Prisma.InputJsonValue, contractHash } });
      await tx.orderEventV13.create({ data: { orderId: order.id, eventType: "CONTRACT_DRAFT_ADDED_BY_ADMIN", actorId: actor.id, payload: { contractId: created.id, version: nextVersion, sourceContractId: id, adminId: actor.id, reason } as Prisma.InputJsonValue, traceId: `tr_${randomUUID()}`, idempotencyKey: `admin-contract-draft:${opId}` } });
      return created;
    });
    // 不代替主人确认，也不改已生效版本；仅 ack 新草案等待主人确认。
    return { resultId: result.id, message: `契约第 ${result.version} 版草案已生成，请由主人确认` };
  });
}

async function executeVisitPlan(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "UPDATE_PLAN") unsupported();
  const reason = readReason(input);
  const plannedStart = dateStr(input.data, "plannedStart");
  const plannedEnd = dateStr(input.data, "plannedEnd");
  if (plannedEnd.getTime() <= plannedStart.getTime()) fail("INVALID_INPUT", "计划签退必须晚于计划签到");
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`visit-plan:${id}`}))`;
    const visit = await tx.visitV13.findUnique({ where: { id }, select: { id: true, orderId: true, checkinAt: true, plannedStart: true, plannedEnd: true } });
    if (!visit) fail("NOT_FOUND", "上门记录不存在");
    if (visit.checkinAt) fail("CONFLICT", "已签到，不能修改计划时间");
    await tx.visitV13.update({ where: { id: visit.id }, data: { plannedStart, plannedEnd } });
    await tx.orderEventV13.create({ data: { orderId: visit.orderId, eventType: "VISIT_PLAN_UPDATED_BY_ADMIN", actorId: actor.id, payload: { visitId: visit.id, previousPlannedStart: visit.plannedStart?.toISOString() ?? null, previousPlannedEnd: visit.plannedEnd?.toISOString() ?? null, plannedStart: plannedStart.toISOString(), plannedEnd: plannedEnd.toISOString(), adminId: actor.id, reason } as Prisma.InputJsonValue, traceId: `tr_${randomUUID()}`, idempotencyKey: `admin-visit-plan:${visit.id}:${plannedStart.toISOString()}` } });
    return null;
  });
  await recordAdminAction({ adminId: actor.id, action: "ADMIN_VISIT_PLAN_UPDATED", targetType: "VISIT", targetId: id, detail: { reason, plannedStart: plannedStart.toISOString(), plannedEnd: plannedEnd.toISOString() } });
  return { id, resource: "visits", operationId: `op_${randomUUID()}`, message: "计划时间已更新" };
}

async function executeTaskTitle(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "UPDATE_DISPLAY") unsupported();
  const reason = readReason(input);
  const title = str(input.data, "title");
  if (title.length > 80) fail("INVALID_INPUT", "任务标题最多 80 字");
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-title:${id}`}))`;
    const task = await tx.taskV13.findUnique({ where: { id }, select: { id: true, orderId: true, title: true } });
    if (!task) fail("NOT_FOUND", "任务不存在");
    if (task.title === title) return { orderId: task.orderId, previous: task.title, unchanged: true };
    await tx.taskV13.update({ where: { id: task.id }, data: { title } });
    await tx.orderEventV13.create({ data: { orderId: task.orderId, eventType: "TASK_TITLE_UPDATED_BY_ADMIN", actorId: actor.id, payload: { taskId: task.id, previousTitle: task.title, title, adminId: actor.id, reason } as Prisma.InputJsonValue, traceId: `tr_${randomUUID()}`, idempotencyKey: `admin-task-title:${task.id}:${Date.now()}` } });
    return { orderId: task.orderId, previous: task.title, unchanged: false };
  });
  await recordAdminAction({ adminId: actor.id, action: "ADMIN_TASK_TITLE_UPDATED", targetType: "TASK", targetId: id, detail: { reason, previousTitle: result.previous, title } });
  return { id, resource: "tasks", operationId: `op_${randomUUID()}`, message: result.unchanged ? "标题未变更" : "标题已更新（原值留痕于订单事件）" };
}

async function executeEvidenceWithdraw(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "WITHDRAW") unsupported();
  const reason = readReason(input);
  const evidence = await prisma.evidenceV13.findUnique({ where: { id }, select: { id: true, orderId: true } });
  if (!evidence) fail("NOT_FOUND", "证据不存在");
  const result = await withdrawEvidenceForAdmin({ orderId: evidence.orderId, evidenceId: evidence.id, adminId: actor.id, reason, requestKey: input.idempotencyKey });
  return { id: evidence.id, resource: "evidences", operationId: `op_${input.idempotencyKey.slice(0, 32)}`, message: result.replay ? "撤回已完成（幂等返回）" : "已撤回，原件保留" };
}

async function executeVerificationReverify(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "REVERIFY") unsupported();
  const reason = readReason(input);
  const verification = await prisma.verificationV13.findUnique({ where: { id }, select: { id: true, taskId: true, orderId: true, task: { select: { id: true, orderId: true } } } });
  if (!verification) fail("NOT_FOUND", "核验记录不存在");
  if (verification.taskId !== verification.task.id || verification.orderId !== verification.task.orderId) fail("CONFLICT", "核验记录与任务归属不一致");
  const data = input.data;
  const taskId = typeof data.taskId === "string" && data.taskId.trim() ? data.taskId.trim() : verification.taskId;
  const orderId = typeof data.orderId === "string" && data.orderId.trim() ? data.orderId.trim() : verification.orderId;
  if (taskId !== verification.taskId || orderId !== verification.orderId) fail("CONFLICT", "本模块不允许通过核验记录的 selected taskId/orderId 指向其他记录");
  const result = await executeAdminTaskReverify({ adminId: actor.id, orderId, taskId, reason, requestKey: input.idempotencyKey });
  return { id: result.verification.id, resource: "verifications", operationId: result.jobId, message: result.replay ? "重验已完成（幂等返回）" : "已生成新核验版本，原核验保留" };
}

async function executeReportCorrect(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "CORRECT_VERSION") unsupported();
  const reason = readReason(input);
  const summary = str(input.data, "summary");
  const expectedLatestVersion = versionNum(input.data, "expectedLatestVersion");
  const report = await prisma.reportV13.findUnique({ where: { id }, select: { id: true, orderId: true } });
  if (!report) fail("NOT_FOUND", "报告不存在");
  const result = await correctFulfillmentReportForAdmin({ orderId: report.orderId, adminId: actor.id, expectedLatestVersion, summary, reason, requestKey: input.idempotencyKey });
  return { id: result.report.id, resource: "reports", operationId: `op_${input.idempotencyKey.slice(0, 32)}`, message: result.replay ? "报告已存在（幂等返回）" : `已生成更正草案第 ${result.report.version} 版，待主人验收` };
}

async function executeWalletAdjust(actor: ManagedActionActor, resource: "wallet-entries" | "users", id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  if (input.action !== "ADJUST") unsupported();
  const reason = readReason(input);
  const amountCents = integerCents(input.data, "amountCents");
  let userId = id;
  if (resource === "wallet-entries") {
    const entry = await prisma.walletEntry.findUnique({ where: { id }, select: { id: true, userId: true } });
    if (!entry) fail("NOT_FOUND", "模拟流水不存在");
    userId = entry.userId;
  } else {
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) fail("NOT_FOUND", "用户不存在");
  }
  // patchAdminUser 走 idempotency-key header + 真实 new Request 调原服务；不放锁事务，避免嵌套。
  const request = new Request(`http://localhost/api/admin/users/${userId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "idempotency-key": input.idempotencyKey },
    body: JSON.stringify({ walletDeltaCents: amountCents, walletAdjustmentReason: reason }),
  });
  const result = await patchAdminUser(actor.id, userId, request) as { id: string; walletCents?: number };
  await recordAdminAction({ adminId: actor.id, action: "ADMIN_WALLET_ADJUST_CREATED", targetType: "WALLET_ENTRY", targetId: userId, detail: { reason, amountCents, balanceAfterCents: result.walletCents ?? null, kind: "ADMIN_ADJUSTMENT" } });
  // result.id is the userId, so the resulting resource is always `users`;
  // returning the source resource would make the UI navigate to a non-existent
  // wallet-entries record and 404.
  return { id: userId, resource: "users", operationId: `op_${input.idempotencyKey.slice(0, 32)}`, message: `已记一笔 ADMIN_ADJUSTMENT 流水（${amountCents > 0 ? "+" : ""}${amountCents} 分，余额 ${result.walletCents ?? "?"} 分）；原 entry 未改` };
}

async function executeKnowledge(actor: ManagedActionActor, id: string, input: ManagedActionInput): Promise<ManagedActionResult> {
  const reviewer = { id: actor.id, displayName: await reviewerName(actor.id) };
  if (input.action === "CREATE") {
    const reason = readReason(input);
    const card = jsonObj(input.data, "card");
    const note = optStr(input.data, "note") ?? reason;
    // 若目标 id 已存在则拒绝，避免 CREATE 变成覆盖；如果调用方给了 card.id，则以 card.id 为准与路径 id 校验一致。
    const targetId = typeof card.id === "string" && card.id.trim() ? card.id.trim() : id;
    if (targetId !== id) fail("INVALID_INPUT", "卡片 id 与目标记录不一致");
    const existing = await prisma.knowledgeCard.findUnique({ where: { id: targetId }, select: { id: true } });
    if (existing) fail("CONFLICT", "知识卡片已存在，不能重复创建");
    const result = await createVetCard({ reviewer, card: { ...card, id: targetId }, note, idempotencyKey: input.idempotencyKey });
    return { id: result.id, resource: "knowledge-cards", operationId: `op_${input.idempotencyKey.slice(0, 32)}`, message: `已创建并生效（版本 ${result.version}）；审核历史已写 KnowledgeReview` };
  }
  if (input.action === "REVISE" || input.action === "RETIRE") {
    const reason = readReason(input);
    const note = optStr(input.data, "note") ?? reason;
    const card = input.action === "REVISE" ? jsonObj(input.data, "card") : undefined;
    const result = await reviewKnowledgeCard({ cardId: id, reviewer, decision: input.action, card, note, idempotencyKey: input.idempotencyKey });
    return { id: result.id, resource: "knowledge-cards", operationId: `op_${input.idempotencyKey.slice(0, 32)}`, message: input.action === "REVISE" ? `已改写并生效（版本 ${result.version}）` : "已下线，历史审核保留" };
  }
  unsupported();
}

async function reviewerName(adminId: string): Promise<string> {
  const admin = await prisma.adminAccount.findUnique({ where: { id: adminId }, select: { displayName: true } });
  return admin?.displayName ?? "管理员";
}

export async function executeManagedAction(
  actor: { id: string; role: "SUPER" },
  resource: string,
  id: string,
  input: { action: string; data: Record<string, unknown>; reason: string; idempotencyKey: string; expectedRevision?: number },
): Promise<{ id: string; resource: string; operationId: string; message: string }> {
  await checkActive(actor);
  readKey(input);
  const reason = readReason(input);
  // knowledge-cards CREATE 允许新 id（尚无记录）：不先做存在性校验；其余场景严格要求真实记录。
  const isKnowledgeCreate = resource === "knowledge-cards" && input.action === "CREATE";
  if (!isKnowledgeCreate) {
    await assertResourceRecord(resource, id);
  }
  switch (resource) {
    case "provider-applications": return executeProviderApplication(actor, id, input);
    case "contracts": return executeContract(actor, id, { ...input, reason });
    case "visits": return executeVisitPlan(actor, id, { ...input, reason });
    case "tasks": return executeTaskTitle(actor, id, { ...input, reason });
    case "evidences": return executeEvidenceWithdraw(actor, id, { ...input, reason });
    case "verifications": return executeVerificationReverify(actor, id, { ...input, reason });
    case "reports": return executeReportCorrect(actor, id, { ...input, reason });
    case "wallet-entries": return executeWalletAdjust(actor, "wallet-entries", id, { ...input, reason });
    case "users": return executeWalletAdjust(actor, "users", id, { ...input, reason });
    case "knowledge-cards": return executeKnowledge(actor, id, { ...input, reason });
    default: unsupported();
  }
}
