import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { Prisma, type FulfillmentStateV13 } from "@prisma/client";
import { reportSnapshotSchema } from "@/lib/contracts";
import { prisma as defaultPrisma } from "@/server/db";
import { appendOrderEvent, OrderError, transitionOrder } from "@/server/orders/state-machine";
import { recordEvidence } from "@/server/orders/evidence";
import { recordPetEvent } from "@/server/pets/events";

type Db = typeof defaultPrisma;
type Location = { latitude?: number; longitude?: number; accuracyM?: number; capturedAt?: string; denied?: boolean };
const storageRoot = () => path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");

function jsonRecord(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function trace() { return `tr_${randomUUID()}`; }
function distanceM(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const rad = (n: number) => n * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude); const dLng = rad(b.longitude - a.longitude);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function serviceLocation(order: { pricingSnapshot: Prisma.JsonValue | null; requestParsed: Prisma.JsonValue | null }) {
  const source = jsonRecord(order.pricingSnapshot);
  const value = jsonRecord(source.serviceLocation ?? order.requestParsed);
  const latitude = typeof value.latitude === "number" ? value.latitude : null;
  const longitude = typeof value.longitude === "number" ? value.longitude : null;
  const radiusM = typeof source.serviceRadiusM === "number" && Number.isFinite(source.serviceRadiusM) && source.serviceRadiusM > 0 ? source.serviceRadiusM : 150;
  return latitude === null || longitude === null ? null : { latitude, longitude, radiusM };
}
export function classifyLocation(order: { pricingSnapshot: Prisma.JsonValue | null; requestParsed: Prisma.JsonValue | null }, input: Location) {
  if (input.denied || typeof input.latitude !== "number" || typeof input.longitude !== "number" || typeof input.accuracyM !== "number" || !Number.isFinite(input.accuracyM) || input.accuracyM < 0 || input.accuracyM > 200) return "LOCATION_UNVERIFIED" as const;
  const target = serviceLocation(order);
  if (!target) return "LOCATION_UNVERIFIED" as const;
  const distance = distanceM(target, { latitude: input.latitude, longitude: input.longitude });
  if (distance + input.accuracyM <= target.radiusM) return "LOCATION_PLAUSIBLE" as const;
  if (distance - input.accuracyM > target.radiusM) return "LOCATION_FLAGGED" as const;
  return "LOCATION_UNVERIFIED" as const;
}

async function providerVisit(visitId: string, actorId: string, db: Db = defaultPrisma) {
  const visit = await db.visitV13.findUnique({ where: { id: visitId }, include: { order: true } });
  if (!visit) throw new OrderError("NOT_FOUND", "上门记录不存在");
  if (visit.sitterId !== actorId || !visit.order.providerId) throw new OrderError("FORBIDDEN", "只有本订单服务方可以操作");
  const profile = await db.providerProfile.findFirst({ where: { id: visit.order.providerId, userId: actorId, status: "approved", isListed: true }, select: { id: true } });
  if (!profile) throw new OrderError("FORBIDDEN", "服务方资料未通过审核");
  return visit;
}

export async function departVisit(input: { visitId: string; actorId: string; location?: Location; idempotencyKey?: string }, db: Db = defaultPrisma) {
  const visit = await providerVisit(input.visitId, input.actorId, db);
  const locationState = classifyLocation(visit.order, input.location ?? { denied: true });
  const key = input.idempotencyKey ?? `visit:${visit.id}:depart`;
  const event = await appendOrderEvent({ orderId: visit.orderId, actorId: input.actorId, eventType: "PROVIDER_DEPARTED", payload: { visitId: visit.id, locationState, location: input.location ?? null }, idempotencyKey: key }, db);
  if (locationState !== "LOCATION_PLAUSIBLE") await openIssue({ orderId: visit.orderId, actorId: input.actorId, type: "LOCATION_CONFLICT", reason: locationState === "LOCATION_FLAGGED" ? "出发定位明显偏离约定服务区域" : "出发定位未验证，需要人工确认", idempotencyKey: `departure-location-issue:${visit.id}:${locationState}`, db });
  return { event, visit, locationState };
}

export async function checkInVisit(input: { visitId: string; actorId: string; location?: Location; idempotencyKey?: string }, db: Db = defaultPrisma) {
  const visit = await providerVisit(input.visitId, input.actorId, db);
  const state = classifyLocation(visit.order, input.location ?? { denied: true });
  const key = input.idempotencyKey ?? `visit:${visit.id}:check-in`;
  const result = await db.$transaction(async (tx) => {
    const existing = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: visit.orderId, idempotencyKey: key } } });
    if (existing) return { event: existing, visit: await tx.visitV13.findUniqueOrThrow({ where: { id: visit.id } }), locationState: state };
    const updated = await tx.visitV13.update({ where: { id: visit.id }, data: { checkinState: state, checkinAt: new Date(), checkinLocation: input.location?.denied ? Prisma.JsonNull : input.location as Prisma.InputJsonValue } });
    const event = await tx.orderEventV13.create({ data: { orderId: visit.orderId, actorId: input.actorId, eventType: "CHECKIN_SUBMITTED", payload: { visitId: visit.id, locationState: state, location: input.location?.denied ? null : input.location }, traceId: trace(), idempotencyKey: key } });
    return { event, visit: updated, locationState: state };
  });
  if (state === "LOCATION_PLAUSIBLE" && visit.order.status === "CONFIRMED") await transitionOrder({ orderId: visit.orderId, actorId: input.actorId, nextStatus: "IN_PROGRESS", idempotencyKey: `order-status:${visit.orderId}:IN_PROGRESS` }, db);
  if (state !== "LOCATION_PLAUSIBLE") await openIssue({ orderId: visit.orderId, taskId: undefined, actorId: input.actorId, type: "LOCATION_CONFLICT", reason: state === "LOCATION_FLAGGED" ? "定位明显偏离约定服务区域" : "定位未验证，需要人工确认签到", idempotencyKey: `location-issue:${visit.id}:${state}`, db });
  return result;
}

export async function issueCaptureToken(input: { taskId: string; actorId: string; ttlSeconds?: number }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db);
  const plain = randomBytes(32).toString("base64url");
  const row = await db.captureTokenV13.create({ data: { tokenDigest: createHash("sha256").update(plain).digest("hex"), orderId: task.orderId, visitId: task.visitId, taskId: task.id, actorId: input.actorId, expiresAt: new Date(Date.now() + (input.ttlSeconds ?? 120) * 1000) } });
  return { token: plain, captureTokenId: row.id, expiresAt: row.expiresAt };
}

async function evidenceFiles(input: { buffer: Buffer; taskId: string; orderId: string; role: string }) {
  const hash = createHash("sha256").update(input.buffer).digest("hex");
  const key = `${new Date().toISOString().slice(0, 10)}/${randomBytes(20).toString("hex")}`;
  const root = storageRoot(); await mkdir(path.join(root, path.dirname(key)), { recursive: true });
  const sanitized = await sharp(input.buffer).rotate().toBuffer();
  const resized = await sharp(sanitized).resize({ width: 1200, withoutEnlargement: true }).toBuffer();
  const resizedMeta = await sharp(resized).metadata();
  const watermarkWidth = Math.max(1, resizedMeta.width ?? 900);
  const watermarkHeight = Math.min(64, Math.max(1, resizedMeta.height ?? 64));
  const svg = Buffer.from(`<svg width="${watermarkWidth}" height="${watermarkHeight}"><rect width="100%" height="100%" fill="#111" fill-opacity=".72"/><text x="16" y="40" fill="white" font-size="22">山海同栖 · ${input.taskId.slice(-8)} · ${new Date().toISOString()}</text></svg>`);
  const preview = await sharp(resized).composite([{ input: svg, gravity: "south" }]).webp().toBuffer();
  await writeFile(path.join(root, `${key}.original`), sanitized); await writeFile(path.join(root, `${key}.preview.webp`), preview);
  return { hash, originalObjectKey: `${key}.original`, previewObjectKey: `${key}.preview.webp`, byteLength: sanitized.byteLength };
}

export async function submitTaskEvidence(input: { taskId: string; actorId: string; buffer: Buffer; mimeType: string; captureToken?: string; evidenceRole: "BEFORE" | "AFTER" | "SINGLE"; idempotencyKey: string }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db);
  const priorEvidence = await db.evidenceV13.findUnique({ where: { taskId_idempotencyKey: { taskId: task.id, idempotencyKey: input.idempotencyKey } } });
  if (priorEvidence) return { evidence: priorEvidence, verification: await verifyTask(task.id, input.actorId, db) };
  if (!/^(image\/(?:jpeg|png|webp))$/.test(input.mimeType) || input.buffer.byteLength > 10 * 1024 * 1024) throw new OrderError("CONFLICT", "仅支持不超过 10MB 的 JPEG、PNG 或 WebP 图片");
  let captureTokenId: string | undefined;
  if (input.captureToken) {
    const digest = createHash("sha256").update(input.captureToken).digest("hex");
    const token = await db.captureTokenV13.findUnique({ where: { tokenDigest: digest } });
    if (!token || token.actorId !== input.actorId || token.taskId !== task.id || token.status !== "ISSUED" || token.expiresAt < new Date()) throw new OrderError("CONFLICT", "采集凭据无效、已过期或不属于此任务");
    const consumed = await db.captureTokenV13.updateMany({ where: { id: token.id, status: "ISSUED", expiresAt: { gt: new Date() } }, data: { status: "CONSUMED", usedAt: new Date() } });
    if (consumed.count !== 1) throw new OrderError("CONFLICT", "采集凭据无效、已过期或已使用");
    captureTokenId = token.id;
  }
  let files: Awaited<ReturnType<typeof evidenceFiles>>;
  try { files = await evidenceFiles({ buffer: input.buffer, taskId: task.id, orderId: task.orderId, role: input.evidenceRole }); }
  catch { throw new OrderError("CONFLICT", "无法读取图片，请重新使用站内相机采集"); }
  const evidence = await recordEvidence({ orderId: task.orderId, visitId: task.visitId, taskId: task.id, uploaderId: input.actorId, captureTokenId, idempotencyKey: input.idempotencyKey, sourceState: captureTokenId ? "CAPTURE_FLOW_BOUND" : "SOURCE_UNVERIFIED", evidenceRole: input.evidenceRole, sha256: files.hash, originalObjectKey: files.originalObjectKey, previewObjectKey: files.previewObjectKey, byteLength: files.byteLength }, db);
  if (captureTokenId) await db.captureTokenV13.update({ where: { id: captureTokenId }, data: { consumedUploadId: evidence.id } });
  await appendOrderEvent({ orderId: task.orderId, actorId: input.actorId, eventType: "EVIDENCE_SUBMITTED", payload: { taskId: task.id, evidenceId: evidence.id, role: input.evidenceRole }, idempotencyKey: `evidence-event:${evidence.id}` }, db);
  const verification = await verifyTask(task.id, input.actorId, db);
  return { evidence, verification };
}

export async function submitTaskData(input: { taskId: string; actorId: string; amountG?: number; answers?: Record<string, string | number>; observation?: string; idempotencyKey: string }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db);
  const submission = { ...(input.amountG === undefined ? {} : { amountG: input.amountG }), ...(input.answers ? { answers: input.answers } : {}), ...(input.observation === undefined ? {} : { observation: input.observation }) };
  const saved = await db.taskV13.update({ where: { id: task.id }, data: { submission: submission as Prisma.InputJsonValue, submittedAt: new Date(), status: "SUBMITTED" } });
  await appendOrderEvent({ orderId: task.orderId, actorId: input.actorId, eventType: "TASK_SUBMITTED", payload: { taskId: task.id, submission }, idempotencyKey: `task-submission:${task.id}:${input.idempotencyKey}` }, db);
  return { task: saved, verification: await verifyTask(task.id, input.actorId, db) };
}

async function openIssue(input: { orderId: string; taskId?: string; actorId?: string; type: string; reason: string; idempotencyKey: string; db?: Db }) {
  const db = input.db ?? defaultPrisma;
  const existing = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
  if (existing && typeof existing.payload === "object" && existing.payload && "issueId" in existing.payload && typeof existing.payload.issueId === "string") return db.issueV13.findUniqueOrThrow({ where: { id: existing.payload.issueId } });
  const issue = await db.issueV13.create({ data: { orderId: input.orderId, taskId: input.taskId, type: input.type, reason: input.reason, status: "WAITING_RESUBMISSION" } });
  await appendOrderEvent({ orderId: input.orderId, actorId: input.actorId, eventType: "ISSUE_OPENED", payload: { issueId: issue.id, taskId: input.taskId, type: input.type, reason: input.reason }, idempotencyKey: input.idempotencyKey }, db);
  const order = await db.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { ownerId: true } });
  await db.notificationV13.create({ data: { userId: order.ownerId, orderId: input.orderId, issueId: issue.id, type: "EVIDENCE_FIX_REQUIRED", message: input.reason, traceId: trace() } });
  return issue;
}

/** Record a location exception through the same issue/notification path used
 * by task verification. The caller has already classified the browser
 * location against the order's configured service radius. */
export async function reportLocationIssue(input: { visitId: string; actorId: string; phase: "depart" | "check-in" | "check-out"; state: "LOCATION_UNVERIFIED" | "LOCATION_FLAGGED" }, db: Db = defaultPrisma) {
  const visit = await providerVisit(input.visitId, input.actorId, db);
  return openIssue({
    orderId: visit.orderId,
    actorId: input.actorId,
    type: "LOCATION_CONFLICT",
    reason: input.state === "LOCATION_FLAGGED" ? `${input.phase}定位明显偏离约定服务区域` : `${input.phase}定位未验证，需要人工确认`,
    idempotencyKey: `location-issue:${input.phase}:${visit.id}:${input.state}`,
    db,
  });
}

export async function verifyTask(taskId: string, actorId: string, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: taskId }, include: { visit: true, evidences: { orderBy: { createdAt: "asc" } } } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, actorId, db);
  const required = Array.isArray(task.requiredEvidence) ? task.requiredEvidence.filter((item): item is string => typeof item === "string") : [];
  const roles = new Set(task.evidences.map((evidence) => evidence.evidenceRole));
  const missing = required.filter((role) => !roles.has(role));
  const submission = jsonRecord(task.submission);
  const findings: string[] = [];
  let state: FulfillmentStateV13 = "EVIDENCE_SUPPORTED";
  let reason = "证据和任务提交已满足协议要求";
  if (missing.length) { state = "INSUFFICIENT"; reason = `缺少证据：${missing.join("、")}`; findings.push("MISSING_EVIDENCE"); }
  const expected = String(task.instruction.match(/(\d+(?:\.\d+)?)g/)?.[1] ?? "");
  if (expected && submission.amountG !== undefined && Number(submission.amountG) !== Number(expected)) { state = "INCONSISTENT"; reason = `实际填写 ${submission.amountG}g，与协议 ${expected}g 不一致`; findings.push("VALUE_MISMATCH"); }
  if (typeof submission.observation === "string" && /呕吐|出血|呼吸困难|受伤/.test(submission.observation)) { state = "HUMAN_REVIEW"; reason = "观察文字包含高风险词，需要人工确认"; findings.push("HIGH_RISK_TEXT"); }
  const questionList = Array.isArray(task.verificationQuestions) ? task.verificationQuestions : [];
  const answers = jsonRecord(submission.answers);
  for (const question of questionList) if (question && typeof question === "object" && !Array.isArray(question)) {
    const item = question as Record<string, unknown>; const actual = answers[String(item.id)];
    if (item.expectedAnswer !== undefined && actual !== undefined && String(actual) !== String(item.expectedAnswer)) { state = "INCONSISTENT"; reason = "核验题答案与宠物档案不一致，需要确认"; findings.push("ANSWER_MISMATCH"); }
  }
  const key = `verification:${task.id}:${createHash("sha256").update(JSON.stringify({ evidenceIds: task.evidences.map((item) => item.id), submission })).digest("hex")}`;
  const prior = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: task.orderId, idempotencyKey: key } } });
  if (prior && typeof prior.payload === "object" && prior.payload && "verificationId" in prior.payload && typeof prior.payload.verificationId === "string") return db.verificationV13.findUniqueOrThrow({ where: { id: prior.payload.verificationId } });
  const verification = await db.verificationV13.create({ data: { orderId: task.orderId, visitId: task.visitId, taskId: task.id, contractVersion: task.contractVersion, evidenceIds: task.evidences.map((item) => item.id), ruleFindings: findings, fulfillmentState: state, reason, recommendedAction: state === "EVIDENCE_SUPPORTED" ? "ACCEPT" : state === "HUMAN_REVIEW" ? "HUMAN_REVIEW" : "REQUEST_RESUBMISSION", traceId: trace() } });
  await db.taskV13.update({ where: { id: task.id }, data: { fulfillmentState: state } });
  await appendOrderEvent({ orderId: task.orderId, actorId, eventType: "TASK_VERIFIED", payload: { taskId: task.id, verificationId: verification.id, fulfillmentState: state, findings }, idempotencyKey: key }, db);
  if (state !== "EVIDENCE_SUPPORTED") await openIssue({ orderId: task.orderId, taskId: task.id, actorId, type: state === "HUMAN_REVIEW" ? "PET_SAFETY_CONCERN" : "MISSING_EVIDENCE", reason, idempotencyKey: `verification-issue:${verification.id}`, db });
  else await db.issueV13.updateMany({ where: { taskId: task.id, status: { in: ["OPEN", "WAITING_RESUBMISSION", "RECHECKING"] } }, data: { status: "RESOLVED", resolution: { verificationId: verification.id } } });
  return verification;
}

export async function recheckIssue(issueId: string, actorId: string, db: Db = defaultPrisma) {
  const issue = await db.issueV13.findUnique({ where: { id: issueId }, select: { id: true, orderId: true, taskId: true } });
  if (!issue?.taskId) throw new OrderError("NOT_FOUND", "补证工单不存在");
  const order = await db.order.findUniqueOrThrow({ where: { id: issue.orderId }, select: { providerId: true } });
  const profile = await db.providerProfile.findFirst({ where: { id: order.providerId ?? "", userId: actorId }, select: { id: true } });
  if (!profile) throw new OrderError("FORBIDDEN", "只有本订单服务方可以补证");
  await db.issueV13.update({ where: { id: issue.id }, data: { status: "RECHECKING" } });
  return verifyTask(issue.taskId, actorId, db);
}

export async function draftFulfillmentReport(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { visitsV13: { include: { tasks: { include: { evidences: true, issues: true, verifications: { orderBy: { createdAt: "desc" }, take: 1 } } } } }, contracts: { where: { approvalStatus: "ACTIVE" }, orderBy: { version: "desc" }, take: 1 } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const isOwner = order.ownerId === actorId; const isProvider = order.sitterId === actorId;
  if (!isOwner && !isProvider) throw new OrderError("FORBIDDEN", "无权查看报告");
  const visit = order.visitsV13[0]; if (!visit) throw new OrderError("CONFLICT", "上门任务尚未生成");
  const contractVersion = order.contracts[0]?.version ?? visit.tasks[0]?.contractVersion ?? 1;
  const items = visit.tasks.map((task) => { const verification = task.verifications[0]; return { taskId: task.id, evidenceIds: task.evidences.map((item) => item.id), verificationIds: verification ? [verification.id] : [], issueIds: task.issues.map((item) => item.id), fulfillmentState: verification?.fulfillmentState ?? task.fulfillmentState, ...(verification?.reason ? { note: verification.reason } : {}) }; });
  const snapshot = reportSnapshotSchema.parse({ orderId, contractVersion, items, state: "DRAFT", generatedAt: new Date().toISOString() });
  const existing = await db.reportV13.findFirst({ where: { orderId, status: "DRAFT" }, orderBy: { version: "desc" } });
  if (existing) return existing;
  return db.reportV13.create({ data: { orderId, contractVersion, snapshot: snapshot as unknown as Prisma.InputJsonValue, status: "DRAFT", version: 1 } });
}

export async function acceptFulfillmentReport(reportId: string, ownerId: string, db: Db = defaultPrisma) {
  const report = await db.reportV13.findUnique({ where: { id: reportId }, include: { order: true } });
  if (!report) throw new OrderError("NOT_FOUND", "报告不存在");
  if (report.order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有订单宠主可以验收");
  if (report.status === "ACCEPTED") return report;
  const accepted = await db.$transaction(async (tx) => {
    const next = await tx.reportV13.update({ where: { id: report.id }, data: { status: "ACCEPTED", acceptedBy: ownerId, acceptedAt: new Date() } });
    if (report.order.status === "SUBMITTED") await tx.order.update({ where: { id: report.orderId }, data: { status: "ACCEPTANCE_PENDING" } });
    await tx.orderEventV13.create({ data: { orderId: report.orderId, actorId: ownerId, eventType: "REPORT_ACCEPTED", payload: { reportId: report.id }, traceId: trace(), idempotencyKey: `report-accepted:${report.id}` } });
    await tx.order.update({ where: { id: report.orderId }, data: { status: "COMPLETED" } });
    await recordPetEvent(tx, { petId: report.order.petId, type: "service_completed", refType: "Order", refId: report.orderId, occurredAt: new Date(), visibility: "PRIVATE" });
    const feeType = report.order.source === "MERCHANT_OWNED" ? "TOOL_FEE" : "PLATFORM_COMMISSION";
    const fee = report.order.source === "MERCHANT_OWNED" ? 200 : Math.round((report.order.priceCents ?? 0) * 0.15);
    await tx.billingEntryV13.upsert({ where: { orderId_feeType: { orderId: report.orderId, feeType } }, create: { orderId: report.orderId, feeType, grossAmountCents: report.order.priceCents ?? 0, platformFeeCents: fee, providerShareCents: Math.max(0, (report.order.priceCents ?? 0) - fee), state: "SIMULATED" }, update: {} });
    return next;
  });
  return accepted;
}

export async function getLatestFulfillmentReport(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { ownerId: true, sitterId: true } });
  if (!order || order.ownerId !== actorId && order.sitterId !== actorId) throw new OrderError(order ? "FORBIDDEN" : "NOT_FOUND", "无权查看报告");
  return db.reportV13.findFirst({ where: { orderId }, orderBy: { version: "desc" } });
}

export async function getEvidenceForActor(evidenceId: string, actorId: string, db: Db = defaultPrisma) {
  const evidence = await db.evidenceV13.findUnique({ where: { id: evidenceId }, include: { order: true } });
  if (!evidence || evidence.order.ownerId !== actorId && evidence.uploaderId !== actorId) throw new OrderError(evidence ? "FORBIDDEN" : "NOT_FOUND", "无权查看证据");
  return evidence;
}

export async function getTaskVerification(taskId: string, actorId: string, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: taskId }, include: { order: true } });
  if (!task || task.order.ownerId !== actorId && task.order.sitterId !== actorId) throw new OrderError(task ? "FORBIDDEN" : "NOT_FOUND", "无权查看核验记录");
  return db.verificationV13.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
}
