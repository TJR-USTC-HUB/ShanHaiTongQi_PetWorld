import { createdAtRange, listPagination } from "./admin/list-query";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Complaint, ComplaintStatus, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { recordAdminAction } from "@/server/admin/audit";
import { isDemoSuper } from "@/server/admin/demo";
import { getComplaintRefundAvailability } from "./orders/refunds";
import type { AdminComplaintMessageInput, ComplaintMessageInput, ComplaintRequestInput, ComplaintResolveInput, CreateComplaintInput } from "@/lib/contracts/complaint";

type Db = typeof prisma | Prisma.TransactionClient;
type Participant = { id: string };
type AdminActor = { id: string };
const HOURS = 60 * 60 * 1_000;
const DAY = 24 * HOURS;
const OPEN_STATUSES: ComplaintStatus[] = ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT", "ANSWERED"];
const ACTION_PREFIX = "complaint:";
const ANSWER_OBJECTION_MS = 72 * HOURS;

export class ComplaintError extends Error {
  constructor(public readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT", message: string) { super(message); }
  get status() { return this.code === "INVALID_INPUT" ? 400 : this.code === "FORBIDDEN" ? 403 : this.code === "NOT_FOUND" ? 404 : 409; }
}

function traceId() { return `tr_${randomUUID()}`; }
function requestHash(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function eventKey(id: string, key: string) { return `${ACTION_PREFIX}${id}:${key}`; }
function assertState(complaint: Complaint, allowed: readonly ComplaintStatus[]) {
  if (!allowed.includes(complaint.status)) throw new ComplaintError("CONFLICT", "当前投诉状态不允许执行此操作");
}
function party(complaint: Complaint, actorId: string) {
  if (complaint.complainantUserId === actorId) return "COMPLAINANT" as const;
  if (complaint.respondentUserId === actorId) return "RESPONDENT" as const;
  throw new ComplaintError("FORBIDDEN", "只有该订单的当事人可以查看或处理投诉");
}
function complainant(complaint: Complaint, actorId: string) {
  if (complaint.complainantUserId !== actorId) throw new ComplaintError("FORBIDDEN", "只有投诉人可以执行此操作");
}
async function assertOwnedMedia(db: Db, mediaIds: string[], actorId: string) {
  if (new Set(mediaIds).size !== mediaIds.length) throw new ComplaintError("INVALID_INPUT", "图片不能重复选择");
  if (mediaIds.length === 0) return;
  const owned = await db.media.count({ where: { id: { in: mediaIds }, ownerId: actorId, mimeType: { startsWith: "image/" } } });
  if (owned !== mediaIds.length) throw new ComplaintError("FORBIDDEN", "只能使用自己上传的图片");
}
async function requireComplaint(id: string, db: Db = prisma) {
  const complaint = await db.complaint.findUnique({ where: { id } });
  if (!complaint) throw new ComplaintError("NOT_FOUND", "投诉不存在");
  return complaint;
}
async function notice(db: Db, complaint: Complaint, userId: string, type: string, message: string) {
  await db.notificationV13.create({ data: { userId, orderId: complaint.orderId, type, priority: complaint.priority, message, traceId: traceId() } });
}
function safeComplaint(complaint: Complaint) {
  const { createRequestId: _key, ...safe } = complaint;
  void _key;
  return safe;
}
function safeMessage(message: { id: string; senderType: string; senderId: string | null; body: string; mediaIds: Prisma.JsonValue; internal: boolean; aiDraft: boolean; createdAt: Date }) {
  return { id: message.id, senderType: message.senderType, senderId: message.senderId, body: message.body, mediaIds: message.mediaIds, internal: message.internal, aiDraft: message.aiDraft, createdAt: message.createdAt };
}

async function inTransaction<T>(db: Db, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return "$transaction" in db ? db.$transaction(work) : work(db);
}

async function autoCloseOne(id: string, now: Date, db: Db) {
  const cutoff = new Date(now.getTime() - ANSWER_OBJECTION_MS);
  return inTransaction(db, async (tx) => {
    const row = await tx.complaint.findUnique({ where: { id } });
    if (!row || row.status !== "ANSWERED" || !row.answeredAt || row.answeredAt > cutoff || ["PENDING", "PROCESSING"].includes(row.refundState)) return false;
    const changed = await tx.complaint.updateMany({ where: { id, status: "ANSWERED", refundState: { notIn: ["PENDING", "PROCESSING"] }, answeredAt: { lte: cutoff } }, data: { status: "CLOSED", closedAt: now } });
    if (changed.count === 0) return false;
    await tx.orderEventV13.create({ data: { orderId: row.orderId, actorId: null, eventType: "COMPLAINT_AUTO_CLOSED", payload: { complaintId: id, objectionWindowHours: 72 }, traceId: traceId(), idempotencyKey: eventKey(id, "auto-close") } });
    return true;
  });
}

/** Lazy sweep runs before complaint reads/writes; callers can schedule it periodically too. */
export async function closeExpiredAnsweredComplaints(now = new Date(), db: Db = prisma) {
  const due = await db.complaint.findMany({ where: { status: "ANSWERED", refundState: { notIn: ["PENDING", "PROCESSING"] }, answeredAt: { lte: new Date(now.getTime() - ANSWER_OBJECTION_MS) } }, select: { id: true }, take: 200 });
  let closed = 0;
  for (const row of due) if (await autoCloseOne(row.id, now, db)) closed++;
  return closed;
}

/** A complaint is available only after service starts, or within seven days of acceptance. */
async function requireEligibleOrder(orderId: string, actorId: string, db: Db) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, ownerId: true, sitterId: true, status: true, provider: { select: { userId: true } }, reportsV13: { where: { status: "ACCEPTED" }, select: { acceptedAt: true }, orderBy: { acceptedAt: "desc" }, take: 1 } } });
  if (!order) throw new ComplaintError("NOT_FOUND", "订单不存在");
  const sitterId = order.sitterId ?? order.provider?.userId;
  const role = order.ownerId === actorId ? "OWNER" as const : sitterId === actorId ? "SITTER" as const : null;
  if (!role || !sitterId) throw new ComplaintError("FORBIDDEN", "只有该订单的宠主或宠托师可以提交投诉");
  if (!["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(order.status)) throw new ComplaintError("CONFLICT", "服务开始后才能申请售后");
  if (["COMPLETED", "ARCHIVED"].includes(order.status)) {
    const completedAt = order.reportsV13[0]?.acceptedAt;
    if (!completedAt || Date.now() - completedAt.getTime() > 7 * DAY) throw new ComplaintError("CONFLICT", "订单完成超过 7 天，不能新建投诉");
  }
  return { order, role, respondentUserId: role === "OWNER" ? sitterId : order.ownerId };
}

export async function createComplaint(actor: Participant, input: CreateComplaintInput, db: typeof prisma = prisma) {
  await closeExpiredAnsweredComplaints(new Date(), db);
  const prior = await db.complaint.findUnique({ where: { complainantUserId_createRequestId: { complainantUserId: actor.id, createRequestId: input.idempotencyKey } } });
  if (prior) {
    if (prior.orderId !== input.orderId || requestHash({ category: prior.category, description: prior.description, mediaIds: prior.mediaIds, requestedResolution: prior.requestedResolution }) !== requestHash({ category: input.category, description: input.description, mediaIds: input.mediaIds, requestedResolution: input.requestedResolution })) throw new ComplaintError("CONFLICT", "幂等键已用于另一份投诉");
    return safeComplaint(prior);
  }
  try {
    return await db.$transaction(async (tx) => {
      // Serialize concurrent complaint creation for the same order on the Order
      // row BEFORE checking active complaints/eligibility. This matches the
      // complaint -> order lock order used by `mutate` and refunds, but here we
      // take the order lock first because no complaint row exists yet.
      await tx.$queryRaw`SELECT "id" FROM "public"."Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
      const { role, respondentUserId } = await requireEligibleOrder(input.orderId, actor.id, tx);
      await assertOwnedMedia(tx, input.mediaIds, actor.id);
      const active = await tx.complaint.findFirst({ where: { orderId: input.orderId, complainantUserId: actor.id, status: { in: OPEN_STATUSES } } });
      if (active) throw new ComplaintError("CONFLICT", "这笔订单已有一件待处理的投诉");
      const complaint = await tx.complaint.create({ data: {
        complaintNo: `C-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`,
        orderId: input.orderId, complainantUserId: actor.id, complainantRole: role,
        respondentUserId, category: input.category, description: input.description,
        mediaIds: input.mediaIds, requestedResolution: input.requestedResolution,
        priority: input.category === "PET_ABNORMAL" ? "HIGH" : "NORMAL",
        acceptDueAt: new Date(Date.now() + 24 * HOURS), createRequestId: input.idempotencyKey,
      } });
      await tx.orderEventV13.create({ data: { orderId: complaint.orderId, actorId: actor.id, eventType: "COMPLAINT_SUBMITTED", payload: { complaintId: complaint.id, complaintNo: complaint.complaintNo, category: complaint.category }, traceId: traceId(), idempotencyKey: eventKey(complaint.id, input.idempotencyKey) } });
      await notice(tx, complaint, respondentUserId, "COMPLAINT_SUBMITTED", "这笔订单有新的售后事项，请查看并等待客服处理");
      return safeComplaint(complaint);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const same = await db.complaint.findUnique({ where: { complainantUserId_createRequestId: { complainantUserId: actor.id, createRequestId: input.idempotencyKey } } });
      if (same) {
        if (same.orderId !== input.orderId || requestHash({ category: same.category, description: same.description, mediaIds: same.mediaIds, requestedResolution: same.requestedResolution }) !== requestHash({ category: input.category, description: input.description, mediaIds: input.mediaIds, requestedResolution: input.requestedResolution })) throw new ComplaintError("CONFLICT", "幂等键已用于另一份投诉");
        return safeComplaint(same);
      }
      throw new ComplaintError("CONFLICT", "这笔订单已有一件待处理的投诉");
    }
    throw error;
  }
}

export async function listPartyComplaints(actor: Participant, orderId?: string, db: Db = prisma) {
  await closeExpiredAnsweredComplaints(new Date(), db);
  const rows = await db.complaint.findMany({ where: { ...(orderId ? { orderId } : {}), OR: [{ complainantUserId: actor.id }, { respondentUserId: actor.id }] }, orderBy: { createdAt: "desc" }, take: 100 });
  return rows.map(safeComplaint);
}
export async function readPartyComplaint(id: string, actor: Participant, db: Db = prisma) {
  await autoCloseOne(id, new Date(), db);
  const complaint = await requireComplaint(id, db);
  party(complaint, actor.id);
  const messages = await db.complaintMessage.findMany({ where: { complaintId: id, internal: false }, orderBy: { createdAt: "asc" } });
  return { ...safeComplaint(complaint), messages: messages.map(safeMessage) };
}

type MutationInput = { id: string; key: string; actorId: string; eventType: string; payload: Record<string, unknown>; authorize: (row: Complaint) => void; work: (tx: Prisma.TransactionClient, row: Complaint) => Promise<Complaint> };
async function mutate(input: MutationInput, db: typeof prisma = prisma) {
  await autoCloseOne(input.id, new Date(), db);
  const digest = requestHash(input.payload);
  const key = eventKey(input.id, input.key);
  const run = async () => db.$transaction(async (tx) => {
    // Lock the complaint row so concurrent admin/user actions serialize; the
    // order row is locked downstream for refund reservations.
    await tx.$queryRaw`SELECT "id" FROM "public"."Complaint" WHERE "id" = ${input.id} FOR UPDATE`;
    const row = await requireComplaint(input.id, tx);
    input.authorize(row);
    const prior = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: row.orderId, idempotencyKey: key } } });
    if (prior) {
      const payload = prior.payload as Record<string, unknown>;
      if (prior.eventType !== input.eventType || payload.complaintId !== row.id || payload.digest !== digest) throw new ComplaintError("CONFLICT", "幂等键已用于另一项操作");
      return safeComplaint(await requireComplaint(input.id, tx));
    }
    const updated = await input.work(tx, row);
    await tx.orderEventV13.create({ data: { orderId: row.orderId, actorId: input.actorId, eventType: input.eventType, payload: { complaintId: row.id, digest, ...input.payload }, traceId: traceId(), idempotencyKey: key } });
    return safeComplaint(updated);
  });
  try { return await run(); }
  catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const row = await requireComplaint(input.id, db);
      input.authorize(row);
      const prior = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: row.orderId, idempotencyKey: key } } });
      const payload = prior?.payload as Record<string, unknown> | undefined;
      if (prior?.eventType === input.eventType && payload?.complaintId === row.id && payload.digest === digest) return safeComplaint(row);
      throw new ComplaintError("CONFLICT", "投诉状态已变化，请刷新后重试");
    }
    throw error;
  }
}

/** Updating a status requires a compare-and-set in the same transaction as its event. */
async function updateState(tx: Prisma.TransactionClient, row: Complaint, allowed: ComplaintStatus[], data: Prisma.ComplaintUpdateManyMutationInput) {
  assertState(row, allowed);
  const result = await tx.complaint.updateMany({ where: { id: row.id, status: { in: allowed } }, data });
  if (result.count !== 1) throw new ComplaintError("CONFLICT", "投诉状态已变化，请刷新后重试");
  return requireComplaint(row.id, tx);
}

/** Refuse to clear financial state once a refund has actually been credited. */
function assertRefundNotExecuted(row: Complaint) {
  if (row.refundState === "DONE") throw new ComplaintError("CONFLICT", "退款已执行，财务结果不可回退；如需再次处理请新建售后申请");
}

export async function addPartyMessage(id: string, actor: Participant, input: ComplaintMessageInput, db: typeof prisma = prisma) {
  return mutate({ id, key: input.idempotencyKey, actorId: actor.id, eventType: "COMPLAINT_MESSAGE_SENT", payload: { bodyHash: requestHash(input.body), mediaIds: input.mediaIds }, authorize: (row) => { party(row, actor.id); }, work: async (tx, row) => {
    assertState(row, ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT"]);
    await assertOwnedMedia(tx, input.mediaIds, actor.id);
    const senderType = party(row, actor.id);
    await tx.complaintMessage.create({ data: { complaintId: id, senderType, senderId: actor.id, body: input.body, mediaIds: input.mediaIds, idempotencyKey: input.idempotencyKey } });
    const expected = senderType === "RESPONDENT" ? "WAITING_RESPONDENT" : "WAITING_COMPLAINANT";
    const updated = row.status === expected ? await updateState(tx, row, [expected], { status: "IN_PROGRESS", respondDueAt: null }) : row;
    await notice(tx, row, senderType === "RESPONDENT" ? row.complainantUserId : row.respondentUserId, "COMPLAINT_MESSAGE", "售后事项有新说明，请查看");
    return updated;
  } }, db);
}

export async function confirmComplaint(id: string, actor: Participant, key: string, db: typeof prisma = prisma) {
  return mutate({ id, key, actorId: actor.id, eventType: "COMPLAINT_CLOSED", payload: { action: "confirm" }, authorize: (row) => complainant(row, actor.id), work: (tx, row) => { if (row.refundState === "PENDING") throw new ComplaintError("CONFLICT", "模拟返还尚未入账，完成后才能确认结案"); return updateState(tx, row, ["ANSWERED"], { status: "CLOSED", closedAt: new Date() }); } }, db);
}
export async function reopenComplaint(id: string, actor: Participant, key: string, db: typeof prisma = prisma) {
  return mutate({ id, key, actorId: actor.id, eventType: "COMPLAINT_REOPENED", payload: { action: "reopen" }, authorize: (row) => complainant(row, actor.id), work: async (tx, row) => {
    assertRefundNotExecuted(row);
    if (row.reopenCount >= 1) throw new ComplaintError("CONFLICT", "这件投诉只能重新处理一次");
    const updated = await updateState(tx, row, ["ANSWERED"], { status: "IN_PROGRESS", reopenCount: { increment: 1 }, verdict: null, resolutionType: null, refundCents: 0, refundState: "NONE", answeredAt: null });
    await notice(tx, row, row.respondentUserId, "COMPLAINT_REOPENED", "投诉人提出重新处理，客服将继续核对");
    return updated;
  } }, db);
}
export async function withdrawComplaint(id: string, actor: Participant, key: string, db: typeof prisma = prisma) {
  return mutate({ id, key, actorId: actor.id, eventType: "COMPLAINT_WITHDRAWN", payload: { action: "withdraw" }, authorize: (row) => complainant(row, actor.id), work: async (tx, row) => {
    const updated = await updateState(tx, row, ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT"], { status: "WITHDRAWN", closedAt: new Date() });
    await notice(tx, row, row.respondentUserId, "COMPLAINT_WITHDRAWN", "投诉人已撤回这件售后事项");
    return updated;
  } }, db);
}

type AdminComplaintListInput = {
  status?: ComplaintStatus;
  priority?: "NORMAL" | "HIGH";
  q?: string;
  page?: number;
  pageSize?: 10 | 20 | 50 | 100;
  from?: string;
  to?: string;
  sortBy?: "createdAt" | "updatedAt" | "priority" | "status";
  sortDir?: "asc" | "desc";
};

export async function listAdminComplaints(input: AdminComplaintListInput, db: Db = prisma) {
  await closeExpiredAnsweredComplaints(new Date(), db);
  const { page, pageSize, skip } = listPagination(input);
  const { sortBy, sortDir = "asc" } = input;
  const createdAt = createdAtRange(input);
  const where: Prisma.ComplaintWhereInput = {
    ...(createdAt ? { createdAt } : {}),
    ...(input.status ? { status: input.status } : {}), ...(input.priority ? { priority: input.priority } : {}),
    ...(input.q ? { OR: [{ complaintNo: { contains: input.q, mode: "insensitive" } }, { orderId: { contains: input.q } }, { category: { contains: input.q, mode: "insensitive" } }] } : {}),
  };
  const orderBy: Prisma.ComplaintOrderByWithRelationInput[] = sortBy
    ? [{ [sortBy]: sortDir }, { id: sortDir }]
    : [{ priority: sortDir }, { createdAt: sortDir }, { id: sortDir }];
  const [rows, total] = await Promise.all([
    db.complaint.findMany({ where, orderBy, skip, take: pageSize }),
    db.complaint.count({ where }),
  ]);
  return { complaints: rows.map(safeComplaint), page, pageSize, total };
}

export async function readAdminComplaint(id: string, db: Db = prisma) {
  await autoCloseOne(id, new Date(), db);
  const complaint = await requireComplaint(id, db);
  const [messages, order] = await Promise.all([
    db.complaintMessage.findMany({ where: { complaintId: id }, orderBy: { createdAt: "asc" } }),
    db.order.findUnique({ where: { id: complaint.orderId }, select: {
      id: true, status: true, source: true, priceCents: true, paidPaymentId: true,
      contracts: { select: { id: true, version: true, approvalStatus: true }, orderBy: { version: "desc" } },
      visitsV13: { select: { id: true, checkinState: true, checkoutState: true }, orderBy: { createdAt: "desc" } },
      tasksV13: { select: { id: true, title: true, status: true, fulfillmentState: true, contractVersion: true }, orderBy: { sequenceNo: "asc" } },
      evidencesV13: { select: { id: true, taskId: true, evidenceRole: true, sourceState: true, receivedAt: true }, orderBy: { receivedAt: "desc" } },
      verificationsV13: { select: { id: true, taskId: true, fulfillmentState: true, ruleFindings: true, reason: true }, orderBy: { createdAt: "desc" } },
      issuesV13: { select: { id: true, type: true, status: true, reason: true }, orderBy: { createdAt: "desc" } },
      reportsV13: { select: { id: true, version: true, status: true }, orderBy: { version: "desc" } },
      eventsV13: { select: { id: true, eventType: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 200 },
    } }),
  ]);
  if (!order) throw new ComplaintError("NOT_FOUND", "关联订单不存在");
  const availability = await getComplaintRefundAvailability({ complaintId: id, orderId: order.id }, db as unknown as typeof prisma);
  const { contracts, visitsV13, tasksV13, evidencesV13, verificationsV13, issuesV13, reportsV13, eventsV13, paidPaymentId: _paidPaymentId, ...orderSummary } = order;
  void _paidPaymentId;
  return { ...safeComplaint(complaint), messages: messages.map(safeMessage), refundAvailability: availability, orderMaterials: { order: { ...orderSummary, paidCents: availability.paidCents }, contracts, visits: visitsV13, tasks: tasksV13, evidences: evidencesV13, verifications: verificationsV13, issues: issuesV13, reports: reportsV13, events: eventsV13 } };
}

function maskPrivateText(value: string) {
  return value
    .replace(/1[3-9]\d{9}/g, "[手机号已隐藏]")
    .replace(/(?:地址|住址|门禁|门锁|门码|门牌|电话|手机|钥匙|密码)\s*[:：=]?\s*[^，,。；;\n]*/gi, "[私密信息已隐藏]")
    .replace(/[\p{Script=Han}A-Za-z0-9]{2,30}(?:路|街|小区|大厦|园区|号楼|栋)\s*[^，,。；;\n]{0,25}?\d+\s*(?:号|室|栋|楼)/gu, "[详细地址已隐藏]");
}

/** Sensitive text is masked until a specific administrator reveals and audits it. */
export async function readAdminComplaintForDisplay(id: string, admin: AdminActor, revealSensitive = false, db: Db = prisma) {
  const detail = await readAdminComplaint(id, db);
  if (revealSensitive) {
    await recordAdminAction({ adminId: admin.id, action: "COMPLAINT_SENSITIVE_VIEW", targetType: "Complaint", targetId: id, detail: { fields: ["description", "requestedResolution", "messages"] } }, db);
    return detail;
  }
  return {
    ...detail,
    description: maskPrivateText(detail.description),
    requestedResolution: maskPrivateText(detail.requestedResolution),
    messages: detail.messages.map((message) => ({ ...message, body: maskPrivateText(message.body) })),
  };
}

export async function acceptComplaint(id: string, admin: AdminActor, key: string, db: typeof prisma = prisma) {
  const demoAdmin = await isDemoSuper(admin.id);
  return mutate({ id, key, actorId: admin.id, eventType: "COMPLAINT_ACCEPTED", payload: { action: "accept" }, authorize: () => {}, work: async (tx, row) => {
    assertRefundNotExecuted(row);
    const updated = await updateState(tx, row, demoAdmin ? [row.status] : ["SUBMITTED"], { status: "IN_PROGRESS", assigneeAdminId: admin.id, ...(demoAdmin ? { verdict: null, resolutionType: null, refundCents: 0, refundState: "NONE", answeredAt: null, closedAt: null } : {}) });
    await recordAdminAction({ adminId: admin.id, action: "COMPLAINT_ACCEPT", targetType: "Complaint", targetId: id, detail: { status: updated.status, demoOverride: demoAdmin } }, tx);
    await notice(tx, row, row.complainantUserId, "COMPLAINT_ACCEPTED", "客服已受理这件售后事项");
    return updated;
  } }, db);
}
export async function requestComplaintInfo(id: string, admin: AdminActor, input: ComplaintRequestInput, db: typeof prisma = prisma) {
  const demoAdmin = await isDemoSuper(admin.id);
  return mutate({ id, key: input.idempotencyKey, actorId: admin.id, eventType: "COMPLAINT_INFO_REQUESTED", payload: { target: input.target, messageHash: requestHash(input.message) }, authorize: () => {}, work: async (tx, row) => {
    assertRefundNotExecuted(row);
    const status = input.target === "RESPONDENT" ? "WAITING_RESPONDENT" : "WAITING_COMPLAINANT";
    const updated = await updateState(tx, row, demoAdmin ? [row.status] : ["IN_PROGRESS"], { status, respondDueAt: new Date(Date.now() + 48 * HOURS),
      ...(demoAdmin ? { verdict: null, resolutionType: null, refundCents: 0, refundState: "NONE", answeredAt: null, closedAt: null } : {}) });
    await tx.complaintMessage.create({ data: { complaintId: id, senderType: "ADMIN", senderId: admin.id, body: input.message, mediaIds: [], internal: false, idempotencyKey: input.idempotencyKey } });
    await recordAdminAction({ adminId: admin.id, action: "COMPLAINT_REQUEST_INFO", targetType: "Complaint", targetId: id, detail: { target: input.target, demoOverride: demoAdmin } }, tx);
    await notice(tx, row, input.target === "RESPONDENT" ? row.respondentUserId : row.complainantUserId, "COMPLAINT_INFO_REQUESTED", "客服请你补充这件售后事项的说明");
    return updated;
  } }, db);
}
export async function addAdminComplaintMessage(id: string, admin: AdminActor, input: AdminComplaintMessageInput, db: typeof prisma = prisma) {
  const demoAdmin = await isDemoSuper(admin.id);
  return mutate({ id, key: input.idempotencyKey, actorId: admin.id, eventType: input.internal ? "COMPLAINT_INTERNAL_NOTE" : "COMPLAINT_ADMIN_MESSAGE", payload: { bodyHash: requestHash(input.body), internal: input.internal }, authorize: () => {}, work: async (tx, row) => {
    if (!demoAdmin) assertState(row, ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT", "ANSWERED"]);
    await tx.complaintMessage.create({ data: { complaintId: id, senderType: "ADMIN", senderId: admin.id, body: input.body, mediaIds: [], internal: input.internal, idempotencyKey: input.idempotencyKey } });
    await recordAdminAction({ adminId: admin.id, action: input.internal ? "COMPLAINT_INTERNAL_NOTE" : "COMPLAINT_ADMIN_MESSAGE", targetType: "Complaint", targetId: id, detail: { internal: input.internal, demoOverride: demoAdmin } }, tx);
    if (!input.internal) {
      await notice(tx, row, row.complainantUserId, "COMPLAINT_ADMIN_MESSAGE", "客服对售后事项有新回复");
      await notice(tx, row, row.respondentUserId, "COMPLAINT_ADMIN_MESSAGE", "客服对售后事项有新回复");
    }
    return row;
  } }, db);
}
export async function resolveComplaint(id: string, admin: AdminActor, input: ComplaintResolveInput, db: typeof prisma = prisma) {
  const demoAdmin = await isDemoSuper(admin.id);
  return mutate({ id, key: input.idempotencyKey, actorId: admin.id, eventType: "COMPLAINT_ANSWERED", payload: { verdict: input.verdict, resolutionType: input.resolutionType, refundCents: input.refundCents, replyHash: requestHash(input.reply) }, authorize: () => {}, work: async (tx, row) => {
    assertRefundNotExecuted(row);
    if (!demoAdmin) assertState(row, ["IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT"]);
    if (!demoAdmin && row.status !== "IN_PROGRESS" && row.respondDueAt && row.respondDueAt.getTime() > Date.now()) throw new ComplaintError("CONFLICT", "仍在等待当事人说明，时限届满后才能直接给出结论");
    const order = await tx.order.findUniqueOrThrow({ where: { id: row.orderId }, select: { paidPaymentId: true, providerId: true, sitterId: true } });
    const refund = input.resolutionType === "REFUND_FULL" || input.resolutionType === "REFUND_PARTIAL";
    if (!refund && input.refundCents !== 0) throw new ComplaintError("INVALID_INPUT", "非退款处理的退款金额必须为 0");
    if (!demoAdmin && input.verdict === "NOT_UPHELD" && (refund || input.resolutionType === "REDO")) throw new ComplaintError("INVALID_INPUT", "投诉不成立时不能选择退款或重新服务");
    if (refund) {
      // Serialize reservations with execution across separate complaints for the same order.
      await tx.$queryRaw`SELECT "id" FROM "public"."Order" WHERE "id" = ${row.orderId} FOR UPDATE`;
      // Real simulated-money constraints apply to every admin, including the demo super.
      const availability = await getComplaintRefundAvailability({ complaintId: row.id, orderId: row.orderId }, tx as unknown as typeof prisma);
      if (availability.paidCents <= 0) throw new ComplaintError("CONFLICT", "订单没有已确认的模拟支付，不能记录退款处理");
      if (input.refundCents <= 0) throw new ComplaintError("INVALID_INPUT", "退款金额必须大于 0");
      if (input.refundCents > availability.reservableCents) throw new ComplaintError("CONFLICT", `退款金额超过订单可退余额：最多 ¥${(availability.reservableCents / 100).toFixed(2)}`);
      if (input.resolutionType === "REFUND_FULL") {
        if (availability.refundedCents > 0 || availability.pendingReservedCents > 0) throw new ComplaintError("CONFLICT", "订单已存在退款记录，不能再次申请全额退款");
        if (input.refundCents !== availability.paidCents) throw new ComplaintError("INVALID_INPUT", "全额退款金额必须等于订单已付金额");
      }
    }
    const updated = await updateState(tx, row, [row.status], { status: "ANSWERED", verdict: input.verdict, resolutionType: input.resolutionType, refundCents: refund ? input.refundCents : 0, refundState: refund ? "PENDING" : "NONE", answeredAt: new Date(), respondDueAt: null,
      ...(demoAdmin ? { closedAt: null } : {}) });
    await tx.complaintMessage.create({ data: { complaintId: id, senderType: "ADMIN", senderId: admin.id, body: input.reply, mediaIds: [], internal: false, idempotencyKey: input.idempotencyKey } });
    await recordAdminAction({ adminId: admin.id, action: "COMPLAINT_RESOLVE", targetType: "Complaint", targetId: id, detail: { verdict: input.verdict, resolutionType: input.resolutionType, refundCents: input.refundCents, refundState: updated.refundState, demoOverride: demoAdmin } }, tx);
    if (!demoAdmin && input.verdict !== "NOT_UPHELD" && (refund || input.resolutionType === "REDO")) {
      const providerId = order.providerId ?? (order.sitterId ? (await tx.providerProfile.findFirst({ where: { userId: order.sitterId }, select: { id: true } }))?.id : null);
      if (providerId) {
        const countKey = eventKey(id, "provider-upheld-counted");
        const counted = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: row.orderId, idempotencyKey: countKey } } });
        if (!counted) {
          await tx.providerProfile.update({ where: { id: providerId }, data: { upheldComplaintCount: { increment: 1 } } });
          await tx.orderEventV13.create({ data: { orderId: row.orderId, actorId: admin.id, eventType: "COMPLAINT_PROVIDER_UPHELD_RECORDED", payload: { complaintId: id, providerId }, traceId: traceId(), idempotencyKey: countKey } });
        }
      }
    }
    await notice(tx, row, row.complainantUserId, "COMPLAINT_ANSWERED", "客服已给出售后处理结论，请查看并确认");
    await notice(tx, row, row.respondentUserId, "COMPLAINT_ANSWERED", "客服已给出售后处理结论，请查看并确认");
    return updated;
  } }, db);
}
