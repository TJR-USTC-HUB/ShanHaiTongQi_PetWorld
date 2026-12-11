import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { Prisma, type FulfillmentStateV13 } from "@prisma/client";
import { reportSnapshotSchema } from "@/lib/contracts";
import { prisma as defaultPrisma } from "@/server/db";
import { appendOrderEvent, OrderError, transitionOrder } from "@/server/orders/state-machine";
import { recordEvidence, recordEvidenceInTx } from "@/server/orders/evidence";
import { recordAdminAction } from "@/server/admin/audit";
import { recordPetEvent } from "@/server/pets/events";
import { chooseExceptionAction, generateReportSummary, interpretObservation } from "@/server/ai/model-ops";
import { evaluateCaptureTimes, normalizeCapturedAt, type CapturedAtSource } from "./capture-time";
import { demoRoute, evaluateWalk, summarizeTrack, type TrackPoint } from "./walk-track";
import { compareBeforeAfterImages, inspectEvidenceImage, isFeedingCheck, photoChecksFromContract, photoCompareChecksFromContract, readEvidencePreview, visionUnavailable, type EvidenceVisionResult, type PhotoCompareResult } from "@/server/ai/vision";

type Db = typeof defaultPrisma;
type Location = { latitude?: number; longitude?: number; accuracyM?: number; capturedAt?: string; denied?: boolean; /** 演示坐标（服务区中心点），仅 DEMO_MODE 允许，并随定位记录保存，审计可见。 */ demo?: boolean };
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

async function providerVisit(visitId: string, actorId: string, db: Prisma.TransactionClient = defaultPrisma, options: { requireInProgress?: boolean } = {}) {
  const visit = await db.visitV13.findUnique({ where: { id: visitId }, include: { order: true } });
  if (!visit) throw new OrderError("NOT_FOUND", "上门记录不存在");
  if (visit.sitterId !== actorId || !visit.order.providerId) throw new OrderError("FORBIDDEN", "只有本订单服务方可以操作");
  const profile = await db.providerProfile.findFirst({ where: { id: visit.order.providerId, userId: actorId, status: "approved", isListed: true }, select: { id: true } });
  if (!profile) throw new OrderError("FORBIDDEN", "服务方资料未通过审核");
  if (options.requireInProgress && visit.order.status !== "IN_PROGRESS") throw new OrderError("CONFLICT", "签到进入服务中后才能提交证据");
  return visit;
}

export async function departVisit(input: { visitId: string; actorId: string; location?: Location; idempotencyKey?: string }, db: Db = defaultPrisma) {
  const visit = await providerVisit(input.visitId, input.actorId, db);
  const location = withDemoCoordinates(visit.order, input.location);
  const locationState = classifyLocation(visit.order, location ?? { denied: true });
  const key = input.idempotencyKey ?? `visit:${visit.id}:depart`;
  const event = await appendOrderEvent({ orderId: visit.orderId, actorId: input.actorId, eventType: "PROVIDER_DEPARTED", payload: { visitId: visit.id, locationState, location: location ?? null }, idempotencyKey: key }, db);
  if (locationState !== "LOCATION_PLAUSIBLE") await openIssue({ orderId: visit.orderId, actorId: input.actorId, type: "LOCATION_CONFLICT", reason: locationState === "LOCATION_FLAGGED" ? "出发定位明显偏离约定服务区域" : "出发定位未验证，需要人工确认", idempotencyKey: `departure-location-issue:${visit.id}:${locationState}`, db });
  return { event, visit, locationState };
}

export async function checkInVisit(input: { visitId: string; actorId: string; location?: Location; idempotencyKey?: string }, db: Db = defaultPrisma) {
  const visit = await providerVisit(input.visitId, input.actorId, db);
  const location = withDemoCoordinates(visit.order, input.location);
  const state = classifyLocation(visit.order, location ?? { denied: true });
  const key = input.idempotencyKey ?? `visit:${visit.id}:check-in`;
  const result = await db.$transaction(async (tx) => {
    const existing = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: visit.orderId, idempotencyKey: key } } });
    if (existing) return { event: existing, visit: await tx.visitV13.findUniqueOrThrow({ where: { id: visit.id } }), locationState: state };
    const updated = await tx.visitV13.update({ where: { id: visit.id }, data: { checkinState: state, checkinAt: new Date(), checkinLocation: location?.denied ? Prisma.JsonNull : location as Prisma.InputJsonValue } });
    const checkinTask = await tx.taskV13.findFirst({ where: { visitId: visit.id, code: "CHECKIN" } });
    if (checkinTask) await tx.taskV13.update({ where: { id: checkinTask.id }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { locationState: state } } });
    const event = await tx.orderEventV13.create({ data: { orderId: visit.orderId, actorId: input.actorId, eventType: "CHECKIN_SUBMITTED", payload: { visitId: visit.id, locationState: state, location: location?.denied ? null : location }, traceId: trace(), idempotencyKey: key } });
    return { event, visit: updated, locationState: state };
  });
  if (state === "LOCATION_PLAUSIBLE" && visit.order.status === "CONFIRMED") await transitionOrder({ orderId: visit.orderId, actorId: input.actorId, nextStatus: "IN_PROGRESS", idempotencyKey: `order-status:${visit.orderId}:IN_PROGRESS` }, db);
  if (state !== "LOCATION_PLAUSIBLE") await openIssue({ orderId: visit.orderId, taskId: undefined, actorId: input.actorId, type: "LOCATION_CONFLICT", reason: state === "LOCATION_FLAGGED" ? "定位明显偏离约定服务区域" : "定位未验证，需要人工确认签到", idempotencyKey: `location-issue:${visit.id}:${state}`, db });
  return result;
}

export async function issueCaptureToken(input: { taskId: string; actorId: string; ttlSeconds?: number }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db, { requireInProgress: true });
  const plain = randomBytes(32).toString("base64url");
  const row = await db.captureTokenV13.create({ data: { tokenDigest: createHash("sha256").update(plain).digest("hex"), orderId: task.orderId, visitId: task.visitId, taskId: task.id, actorId: input.actorId, expiresAt: new Date(Date.now() + (input.ttlSeconds ?? 120) * 1000) } });
  return { token: plain, captureTokenId: row.id, expiresAt: row.expiresAt };
}

const beijing = (value: Date) => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(value).replace(/\//g, "-");
async function evidenceFiles(input: { buffer: Buffer; taskId: string; orderId: string; role: string; capturedAt?: Date | null }) {
  const hash = createHash("sha256").update(input.buffer).digest("hex");
  const key = `${new Date().toISOString().slice(0, 10)}/${randomBytes(20).toString("hex")}`;
  const root = storageRoot(); await mkdir(path.join(root, path.dirname(key)), { recursive: true });
  const sanitized = await sharp(input.buffer).rotate().toBuffer();
  const resized = await sharp(sanitized).resize({ width: 1200, withoutEnlargement: true }).toBuffer();
  const resizedMeta = await sharp(resized).metadata();
  const watermarkWidth = Math.max(1, resizedMeta.width ?? 900);
  const watermarkHeight = Math.min(64, Math.max(1, resizedMeta.height ?? 64));
  // 水印两行：任务与角色；拍摄时间（手机上报）与服务器接收时间，都用北京时间，方便一眼看出前后图不是同一时刻
  const receivedLabel = beijing(new Date());
  const shotLabel = input.capturedAt ? `拍摄 ${beijing(input.capturedAt)} · ` : "";
  const svg = Buffer.from(`<svg width="${watermarkWidth}" height="${watermarkHeight}"><rect width="100%" height="100%" fill="#111" fill-opacity=".72"/><text x="16" y="26" fill="white" font-size="20">山海同栖 · ${input.taskId.slice(-8)} · ${input.role}</text><text x="16" y="52" fill="white" font-size="20">${shotLabel}接收 ${receivedLabel}</text></svg>`);
  const preview = await sharp(resized).composite([{ input: svg, gravity: "south" }]).webp().toBuffer();
  const originalPath = path.join(root, `${key}.original`);
  const previewPath = path.join(root, `${key}.preview.webp`);
  let originalCreated = false;
  let previewCreated = false;
  try {
    const originalHandle = await open(originalPath, "wx");
    originalCreated = true;
    try { await originalHandle.writeFile(input.buffer); } finally { await originalHandle.close(); }
    const previewHandle = await open(previewPath, "wx");
    previewCreated = true;
    try { await previewHandle.writeFile(preview); } finally { await previewHandle.close(); }
  } catch (error) {
    if (previewCreated) await unlink(previewPath).catch(() => undefined);
    if (originalCreated) await unlink(originalPath).catch(() => undefined);
    throw error;
  }
  return { hash, originalObjectKey: `${key}.original`, previewObjectKey: `${key}.preview.webp`, byteLength: input.buffer.byteLength };
}

/** 演示定位：客户端只声明 demo:true，坐标由服务端取订单的服务位置（区/城市中心或地址坐标）填入，所以任何地区的订单都能演示。 */
export function withDemoCoordinates(order: { pricingSnapshot: Prisma.JsonValue | null; requestParsed: Prisma.JsonValue | null }, location: Location | undefined): Location | undefined {
  if (!location?.demo || typeof location.latitude === "number") return location;
  const target = serviceLocation(order);
  return target ? { ...location, latitude: target.latitude, longitude: target.longitude, accuracyM: 30 } : location;
}
/** 演示坐标不是真实定位：只有演示模式接受，且会被如实记录。 */
export function assertDemoLocationAllowed(demo: boolean | undefined) { if (demo && !demoUploadEnabled()) throw new OrderError("CONFLICT", "仅演示模式允许使用演示定位"); }
/** 演示上传开关：与 DEMO_MODE 同一个开关，生产环境默认关闭。 */
export function demoUploadEnabled(env: Record<string, string | undefined> = process.env): boolean { return env.DEMO_MODE?.trim() === "true"; }

export async function submitTaskEvidence(input: { taskId: string; actorId: string; buffer: Buffer; mimeType: string; captureToken?: string; evidenceRole: "BEFORE" | "AFTER" | "SINGLE"; idempotencyKey: string;
  /** CAMERA：站内相机（默认）。SYSTEM_CAMERA：系统相机/水印相机拍摄（浏览器无法证明确为现场实拍）。DEMO_UPLOAD：演示模式下从相册选图，来源如实记为补充上传。 */
  /** ALBUM：宠托师从手机相册选图（任何模式都允许，记为“补充上传”，不当作现场拍摄）。 */
  source?: "CAMERA" | "SYSTEM_CAMERA" | "DEMO_UPLOAD" | "ALBUM";
  /** 拍摄时间（ISO）及来源：设备时钟 / 照片 EXIF / 文件修改时间。与服务器接收时间分开保存。 */
  capturedAt?: string; capturedAtSource?: CapturedAtSource;
  /** 先把照片存下来并让主人马上看到，AI 核验由调用方稍后另行触发（真实模型时用，核验要几秒到几十秒） */
  deferVerification?: boolean }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db, { requireInProgress: true });
  if (input.source === "DEMO_UPLOAD" && !demoUploadEnabled()) throw new OrderError("CONFLICT", "仅演示模式允许从相册选图上传；请使用站内相机拍摄");
  const capturedAt = normalizeCapturedAt(input.capturedAt, new Date());
  if (input.capturedAt && !capturedAt) throw new OrderError("CONFLICT", "拍摄时间不合法或晚于当前时间，请校准手机时间后重新拍摄");
  const priorEvidence = await db.evidenceV13.findUnique({ where: { taskId_idempotencyKey: { taskId: task.id, idempotencyKey: input.idempotencyKey } } });
  if (priorEvidence) return { evidence: priorEvidence, verification: (input.deferVerification ? null : await verifyTask(task.id, input.actorId, db)) as Awaited<ReturnType<typeof verifyTask>> };
  if (!/^(image\/(?:jpeg|png|webp))$/.test(input.mimeType) || input.buffer.byteLength > 10 * 1024 * 1024) throw new OrderError("CONFLICT", "仅支持不超过 10MB 的 JPEG、PNG 或 WebP 图片");
  let captureTokenId: string | undefined;
  if (!input.captureToken) throw new OrderError("CONFLICT", "请先通过站内相机领取一次性采集凭据");
  {
    const digest = createHash("sha256").update(input.captureToken).digest("hex");
    const token = await db.captureTokenV13.findUnique({ where: { tokenDigest: digest } });
    if (!token || token.actorId !== input.actorId || token.taskId !== task.id || token.status !== "ISSUED" || token.expiresAt < new Date()) throw new OrderError("CONFLICT", "采集凭据无效、已过期或不属于此任务");
    const consumed = await db.captureTokenV13.updateMany({ where: { id: token.id, status: "ISSUED", expiresAt: { gt: new Date() } }, data: { status: "CONSUMED", usedAt: new Date() } });
    if (consumed.count !== 1) throw new OrderError("CONFLICT", "采集凭据无效、已过期或已使用");
    captureTokenId = token.id;
  }
  let files: Awaited<ReturnType<typeof evidenceFiles>>;
  try { files = await evidenceFiles({ buffer: input.buffer, taskId: task.id, orderId: task.orderId, role: input.evidenceRole, capturedAt }); }
  catch { throw new OrderError("CONFLICT", "无法读取图片，请重新使用站内相机采集"); }
  const evidence = await recordEvidence({ orderId: task.orderId, visitId: task.visitId, taskId: task.id, uploaderId: input.actorId, captureTokenId, idempotencyKey: input.idempotencyKey, sourceState: input.source === "DEMO_UPLOAD" || input.source === "ALBUM" ? "SUPPLEMENTAL_UPLOAD" : input.source === "SYSTEM_CAMERA" ? "SYSTEM_CAMERA" : captureTokenId ? "CAPTURE_FLOW_BOUND" : "SOURCE_UNVERIFIED", ...(capturedAt ? { capturedAt, capturedAtSource: input.capturedAtSource ?? "DEVICE_CLOCK" } : {}), evidenceRole: input.evidenceRole, sha256: files.hash, originalObjectKey: files.originalObjectKey, previewObjectKey: files.previewObjectKey, byteLength: files.byteLength }, db);
  if (captureTokenId) await db.captureTokenV13.update({ where: { id: captureTokenId }, data: { consumedUploadId: evidence.id } });
  await appendOrderEvent({ orderId: task.orderId, actorId: input.actorId, eventType: "EVIDENCE_SUBMITTED", payload: { taskId: task.id, evidenceId: evidence.id, role: input.evidenceRole }, idempotencyKey: `evidence-event:${evidence.id}` }, db);
  // 延后核验时 verification 为 null（照片先发给主人，核验结果稍后出现）；类型上仍按已核验处理，调用方在延后模式下不读取它
  const verification = (input.deferVerification ? null : await verifyTask(task.id, input.actorId, db)) as Awaited<ReturnType<typeof verifyTask>>;
  return { evidence, verification };
}

export async function submitTaskData(input: { taskId: string; actorId: string; amountG?: number; answers?: Record<string, string | number>; observation?: string; idempotencyKey: string; deferVerification?: boolean }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db, { requireInProgress: true });
  const eventKey = `task-submission:${task.id}:${input.idempotencyKey}`;
  const prior = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: task.orderId, idempotencyKey: eventKey } } });
  if (prior) {
    const current = await db.taskV13.findUniqueOrThrow({ where: { id: task.id } });
    const verification = await db.verificationV13.findFirst({ where: { taskId: task.id }, orderBy: { createdAt: "desc" } });
    return { task: current, verification };
  }
  const submission = { ...(input.amountG === undefined ? {} : { amountG: input.amountG }), ...(input.answers ? { answers: input.answers } : {}), ...(input.observation === undefined ? {} : { observation: input.observation }) };
  const saved = await db.taskV13.update({ where: { id: task.id }, data: { submission: submission as Prisma.InputJsonValue, submittedAt: new Date(), status: "SUBMITTED" } });
  await appendOrderEvent({ orderId: task.orderId, actorId: input.actorId, eventType: "TASK_SUBMITTED", payload: { taskId: task.id, submission }, idempotencyKey: eventKey }, db);
  return { task: saved, verification: (input.deferVerification ? null : await verifyTask(task.id, input.actorId, db)) as Awaited<ReturnType<typeof verifyTask>> };
}

async function openIssue(input: { orderId: string; taskId?: string; actorId?: string; type: string; reason: string; severity?: string; priority?: string; idempotencyKey: string; db?: Db }) {
  const db = input.db ?? defaultPrisma;
  const decision = await chooseExceptionAction({ issueType: input.type, reason: input.reason, taskId: input.taskId, usage: { orderId: input.orderId, userId: input.actorId } });
  // A denied location has no coordinate to re-submit against.  It must go to
  // manual confirmation instead of being presented as a normal evidence fix.
  const humanReview = decision.action === "HUMAN_REVIEW" || (input.type === "LOCATION_CONFLICT" && /未验证|拒绝|人工确认/.test(input.reason));
  try {
    return await db.$transaction(async (tx) => {
      const existing = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
      if (existing && typeof existing.payload === "object" && existing.payload && "issueId" in existing.payload && typeof existing.payload.issueId === "string") return tx.issueV13.findUniqueOrThrow({ where: { id: existing.payload.issueId } });
      const issue = await tx.issueV13.create({ data: { orderId: input.orderId, taskId: input.taskId, type: input.type, severity: humanReview ? "HIGH" : input.severity ?? "MEDIUM", reason: decision.instruction, status: humanReview ? "HUMAN_REVIEW" : "WAITING_RESUBMISSION" } });
      await tx.orderEventV13.create({ data: { orderId: input.orderId, actorId: input.actorId, eventType: "ISSUE_OPENED", payload: { issueId: issue.id, taskId: input.taskId, type: input.type, reason: decision.instruction, action: decision.action, modelMode: decision.mode }, idempotencyKey: input.idempotencyKey, traceId: trace() } });
      const order = await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { ownerId: true } });
      await tx.notificationV13.create({ data: { userId: order.ownerId, orderId: input.orderId, issueId: issue.id, type: input.type === "PET_SAFETY_CONCERN" ? "PET_SAFETY_CONCERN" : "EVIDENCE_FIX_REQUIRED", priority: humanReview ? "HIGH" : input.priority ?? "NORMAL", message: decision.instruction, traceId: trace() } });
      return issue;
    });
  } catch (error) {
    // A unique event conflict aborts the losing transaction. Read the winner
    // using the root client after rollback so concurrent replays converge.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const replay = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: input.orderId, idempotencyKey: input.idempotencyKey } } });
      if (replay && typeof replay.payload === "object" && replay.payload && "issueId" in replay.payload && typeof replay.payload.issueId === "string") return db.issueV13.findUniqueOrThrow({ where: { id: replay.payload.issueId } });
    }
    throw error;
  }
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

/** A sitter can request manual review when browser capture permissions are
 * unavailable. This creates the same durable issue/notification trail as a
 * failed rule check; it never marks the task complete. */
export async function requestTaskHumanReview(input: { taskId: string; actorId: string; reason?: string }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, select: { id: true, orderId: true, visitId: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  await providerVisit(task.visitId, input.actorId, db);
  return openIssue({ orderId: task.orderId, taskId: task.id, actorId: input.actorId, type: "EVIDENCE_CAPTURE_UNAVAILABLE", severity: "HIGH", priority: "HIGH", reason: input.reason ?? "浏览器未授予相机权限，需要人工确认取证", idempotencyKey: `capture-manual-review:${task.id}`, db });
}

/** Check the temporal boundary before a visit can be signed out. Tasks that
 * are part of the visit must have a submission, and none may be timestamped
 * after the requested checkout instant. */
export async function assertTasksReadyForCheckout(visitId: string, at = new Date(), db: Db = defaultPrisma) {
  const tasks = await db.taskV13.findMany({ where: { visitId }, select: { code: true, submittedAt: true, fulfillmentState: true } });
  // 主人已经看过并通过的任务（HUMAN_CONFIRMED）也算完成，不能因为宠托师没点“提交”就卡住签退
  const pending = tasks.filter((task) => !["CHECKIN", "CHECKOUT"].includes(task.code) && !task.submittedAt && task.fulfillmentState !== "HUMAN_CONFIRMED");
  if (pending.length) throw new OrderError("CONFLICT", "签退前必须提交所有履约任务");
  if (tasks.some((task) => task.submittedAt && task.submittedAt > at)) throw new OrderError("CONFLICT", "签退时间早于任务提交时间");
}

/** 图片内容检查：只按生效协议里的照片审核点，取该角色最新一张图；规则结论优先，视觉只增补。 */
async function inspectTaskPhotos(task: { id: string; orderId: string; code: string; subjectKey: string; title: string; contractVersion: number; evidences: Array<{ id: string; evidenceRole: string; previewObjectKey: string }> }, actorId: string, db: Db) {
  const contract = await db.careContractV13.findFirst({ where: { orderId: task.orderId, version: task.contractVersion }, select: { content: true } });
  const results: EvidenceVisionResult[] = [];
  for (const check of photoChecksFromContract(contract?.content, task.code, task.subjectKey).slice(0, 3)) {
    const evidence = [...task.evidences].reverse().find((item) => item.evidenceRole === check.role);
    if (!evidence) continue; // 缺证据由规则层处理
    const id = { evidenceId: evidence.id, role: check.role, subject: check.subject, checkId: check.checkId };
    let image: Buffer;
    try { image = await readEvidencePreview(evidence.previewObjectKey); } catch { results.push(visionUnavailable(id, "EVIDENCE_FILE_UNREADABLE")); continue; }
    results.push(await inspectEvidenceImage({ ...id, taskTitle: task.title, image, usage: { orderId: task.orderId, userId: actorId } }));
  }
  return results;
}

/** 洗护美容：协议里有“服务前后对比”核验项的任务，取前图和后图最新一张，交视觉模型对比。 */
async function compareTaskPhotos(task: { id: string; orderId: string; code: string; subjectKey: string; contractVersion: number; evidences: Array<{ id: string; evidenceRole: string; previewObjectKey: string }> }, actorId: string, db: Db): Promise<PhotoCompareResult[]> {
  const contract = await db.careContractV13.findFirst({ where: { orderId: task.orderId, version: task.contractVersion }, select: { content: true } });
  const checks = photoCompareChecksFromContract(contract?.content, task.code, task.subjectKey);
  if (!checks.length) return [];
  const before = [...task.evidences].reverse().find((item) => item.evidenceRole === "BEFORE");
  const after = [...task.evidences].reverse().find((item) => item.evidenceRole === "AFTER");
  if (!before || !after) return [];   // 缺前后图由规则层处理
  let beforeImage: Buffer; let afterImage: Buffer;
  try { [beforeImage, afterImage] = await Promise.all([readEvidencePreview(before.previewObjectKey), readEvidencePreview(after.previewObjectKey)]); }
  catch { return checks.map((check) => ({ checkId: check.checkId, expectation: check.expectation, sameSubject: "UNSURE" as const, change: "UNCLEAR" as const, reason: "前后照片文件读取失败", mode: "unavailable" as const, fallbackReason: "EVIDENCE_FILE_UNREADABLE" })); }
  const results: PhotoCompareResult[] = [];
  for (const check of checks.slice(0, 1)) results.push(await compareBeforeAfterImages({ ...check, before: beforeImage, after: afterImage, usage: { orderId: task.orderId, userId: actorId } }));
  return results;
}


/** 协议里遛狗核验项的最低时长和距离；缺省 10 分钟 / 300 米。 */
function walkExpectFromContract(content: unknown, taskCode: string, subjectKey = ""): { minMinutes: number; minMeters: number } {
  const tasks = content && typeof content === "object" && !Array.isArray(content) ? (content as { tasks?: unknown }).tasks : undefined;
  const task = Array.isArray(tasks) ? tasks.find((item) => item && typeof item === "object" && (item as { code?: unknown }).code === taskCode && ((item as { subject?: { petId?: unknown } }).subject?.petId ?? "") === subjectKey) as { checks?: unknown } | undefined : undefined;
  const check = Array.isArray(task?.checks) ? (task!.checks as Array<{ capability?: unknown; params?: { minMinutes?: unknown; minMeters?: unknown } }>).find((item) => item?.capability === "WALK_TRACK") : undefined;
  const minMinutes = typeof check?.params?.minMinutes === "number" ? check.params.minMinutes : 10;
  const minMeters = typeof check?.params?.minMeters === "number" ? check.params.minMeters : 300;
  return { minMinutes, minMeters };
}

export type TrackPointInput = { latitude: number; longitude: number; accuracyM?: number; recordedAt: string };
/**
 * 宠托师遛狗期间上报定位点（每次最多 60 个）。
 * 真实定位点的时间必须在“现在前 15 分钟到后 2 分钟”之内；演示模式（DEMO_MODE）可以让服务器按约定时长和距离生成一条模拟路线。
 */
export async function recordTrackPoints(input: { taskId: string; actorId: string; points?: TrackPointInput[]; demo?: { minutes: number; meters: number } }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { visit: { include: { order: true } } } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  if (task.code !== "WALK") throw new OrderError("CONFLICT", "只有遛狗任务需要上报轨迹");
  await providerVisit(task.visitId, input.actorId, db, { requireInProgress: true });
  if (task.status === "SUBMITTED") throw new OrderError("CONFLICT", "任务已提交，不能再上报轨迹");
  const now = new Date();
  let rows: TrackPoint[] = [];
  let demo = false;
  if (input.demo) {
    assertDemoLocationAllowed(true);
    const target = serviceLocation(task.visit.order);
    if (!target) throw new OrderError("CONFLICT", "订单没有服务地点坐标，不能生成模拟路线");
    rows = demoRoute(target, Math.min(Math.max(input.demo.minutes, 5), 180), Math.min(Math.max(input.demo.meters, 100), 20_000), now);
    demo = true;
    await db.visitTrackPointV13.deleteMany({ where: { taskId: task.id, demo: true } });
  } else {
    const list = input.points ?? [];
    if (!list.length || list.length > 60) throw new OrderError("CONFLICT", "每次上报 1 到 60 个定位点");
    for (const point of list) {
      const at = new Date(point.recordedAt);
      if (!Number.isFinite(at.getTime()) || !(point.latitude >= -90 && point.latitude <= 90) || !(point.longitude >= -180 && point.longitude <= 180) || (point.accuracyM !== undefined && !(point.accuracyM >= 0 && point.accuracyM <= 1000))) throw new OrderError("CONFLICT", "定位点不合法");
      if (at.getTime() < now.getTime() - 15 * 60_000 || at.getTime() > now.getTime() + 2 * 60_000) throw new OrderError("CONFLICT", "定位点的时间和服务器时间相差太大，请检查手机时间");
      rows.push({ latitude: point.latitude, longitude: point.longitude, accuracyM: point.accuracyM ?? null, recordedAt: at });
    }
  }
  await db.visitTrackPointV13.createMany({ data: rows.map((point) => ({ orderId: task.orderId, visitId: task.visitId, taskId: task.id, latitude: point.latitude, longitude: point.longitude, accuracyM: point.accuracyM ?? null, recordedAt: point.recordedAt, demo })) });
  return walkTrackView(task.id, db);
}

/** 遛狗轨迹的实时视图：累计时长/距离/最近定位，以及用于画线的定位点（最多 120 个）。 */
async function walkTrackView(taskId: string, db: Db) {
  const task = await db.taskV13.findUniqueOrThrow({ where: { id: taskId }, select: { id: true, status: true, orderId: true, code: true, subjectKey: true, contractVersion: true } });
  const [points, contract] = await Promise.all([
    db.visitTrackPointV13.findMany({ where: { taskId }, orderBy: { recordedAt: "asc" }, select: { latitude: true, longitude: true, accuracyM: true, recordedAt: true, demo: true } }),
    db.careContractV13.findFirst({ where: { orderId: task.orderId, version: task.contractVersion }, select: { content: true } }),
  ]);
  const expect = walkExpectFromContract(contract?.content, task.code, task.subjectKey);
  const summary = summarizeTrack(points);
  const verdict = evaluateWalk(summary, expect);
  const stride = Math.max(1, Math.ceil(points.length / 120));
  const last = points.at(-1);
  return {
    taskId: task.id, status: task.status, expect,
    summary: { pointCount: summary.pointCount, durationMinutes: Math.round(summary.durationMs / 60_000), distanceM: summary.distanceM, maxSpeedKmh: summary.maxSpeedKmh, fastSegments: summary.fastSegments, gaps: summary.gaps, lastAt: summary.lastAt },
    verdict: { state: verdict.state, reason: verdict.reason },
    demo: points.some((point) => point.demo),
    last: last ? { latitude: last.latitude, longitude: last.longitude, recordedAt: last.recordedAt, ageSeconds: Math.max(0, Math.round((Date.now() - last.recordedAt.getTime()) / 1000)) } : null,
    points: points.filter((_, index) => index % stride === 0 || index === points.length - 1).map((point) => ({ latitude: point.latitude, longitude: point.longitude })),
  };
}

/** 后台查看这单的遛狗轨迹（调用方必须已通过后台鉴权）。 */
export async function getWalkTrackForAdmin(orderId: string, db: Db = defaultPrisma) {
  const task = await db.taskV13.findFirst({ where: { orderId, code: "WALK" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  return task ? walkTrackView(task.id, db) : null;
}

/** 主人或服务方查看这单的遛狗轨迹。没有遛狗任务返回 null。 */
export async function getWalkTrack(input: { orderId: string; actorId: string }, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { ownerId: true, provider: { select: { userId: true } } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== input.actorId && order.provider?.userId !== input.actorId) throw new OrderError("FORBIDDEN", "无权查看该订单");
  const task = await db.taskV13.findFirst({ where: { orderId: input.orderId, code: "WALK" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  return task ? walkTrackView(task.id, db) : null;
}

type AdminVerifyContext = { orderId: string; reason: string; requestKey: string };

async function assertAdminVerificationContext(db: Prisma.TransactionClient, task: { orderId: string; fulfillmentState: FulfillmentStateV13 }, context: AdminVerifyContext, adminId: string) {
  const admin = await db.adminAccount.findUnique({ where: { id: adminId }, select: { status: true, role: true } });
  if (!admin || admin.status !== "ACTIVE" || !["SUPER", "SUPPORT"].includes(admin.role)) throw new OrderError("FORBIDDEN", "当前后台账号没有任务重验权限");
  if (task.orderId !== context.orderId) throw new OrderError("NOT_FOUND", "该订单下不存在此任务");
  const order = await db.order.findUnique({ where: { id: context.orderId }, select: { status: true } });
  if (!order || !["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(order.status)) throw new OrderError("CONFLICT", "当前订单状态不能重新核验任务");
  if (task.fulfillmentState === "HUMAN_CONFIRMED") throw new OrderError("CONFLICT", "主人已确认本任务，不能用后台重验覆盖其结论");
  if (await db.reportV13.count({ where: { orderId: context.orderId, status: "ACCEPTED" } })) throw new OrderError("CONFLICT", "报告已经验收，请通过售后处理，不改写原核验");
}

async function runTaskVerification(taskId: string, actorId: string, db: Db, existingIssueId?: string, adminContext?: AdminVerifyContext) {
  const task = await db.taskV13.findUnique({ where: { id: taskId }, include: { visit: true, evidences: { where: { withdrawnAt: null }, orderBy: { createdAt: "asc" } } } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  if (adminContext) await assertAdminVerificationContext(db, task, adminContext, actorId);
  else await providerVisit(task.visitId, actorId, db);
  // 主人已确认这项（以主人为准）：之后只有新上传了照片才重新核验，否则保留主人的确认，不被重新核验覆盖
  if (!adminContext && task.fulfillmentState === "HUMAN_CONFIRMED") {
    const confirmedAt = await db.orderEventV13.findFirst({ where: { orderId: task.orderId, eventType: "OWNER_CONFIRMED_TASK", payload: { path: ["taskId"], equals: task.id } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const newer = confirmedAt ? task.evidences.some((item) => item.createdAt > confirmedAt.createdAt) : true;
    const latestKept = await db.verificationV13.findFirst({ where: { taskId: task.id }, orderBy: { version: "desc" } });
    if (!newer && latestKept) return latestKept;
  }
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
  // The model may add findings about free-form text, but deterministic rules
  // above remain authoritative for high-risk and numeric conflicts.
  if (typeof submission.observation === "string" || submission.amountG !== undefined) {
    const interpretation = await interpretObservation({
      observation: typeof submission.observation === "string" ? submission.observation : undefined,
      expectedAmountG: expected ? Number(expected) : undefined,
      usage: { orderId: task.orderId, userId: actorId },
    });
    findings.push(`MODEL_MODE:${interpretation.mode === "model" ? "MODEL" : "RULE"}`);
    for (const finding of interpretation.findings) if (!findings.includes(finding)) findings.push(finding);
    if (interpretation.mentionsRisk) { state = "HUMAN_REVIEW"; reason = "观察文字包含高风险描述，需要人工确认"; }
    else if (interpretation.mentionsAmountConflict) { state = "INCONSISTENT"; reason = interpretation.findings.find((item) => /投喂量|克|g/.test(item)) ?? "观察文字与填写数值不一致，需要确认"; }
  }
  const questionList = Array.isArray(task.verificationQuestions) ? task.verificationQuestions : [];
  const answers = jsonRecord(submission.answers);
  for (const question of questionList) if (question && typeof question === "object" && !Array.isArray(question)) {
    const item = question as Record<string, unknown>; const actual = answers[String(item.id)];
    if (item.expectedAnswer !== undefined && actual === undefined) { state = "INSUFFICIENT"; reason = "缺少核验题答案"; findings.push("ANSWER_MISSING"); }
    else if (item.expectedAnswer !== undefined && String(actual) !== String(item.expectedAnswer)) { state = "INCONSISTENT"; reason = "核验题答案与宠物档案不一致，需要确认"; findings.push("ANSWER_MISMATCH"); }
  }
  const evidenceOutOfWindow = task.evidences.some((item) => Boolean((task.visit.checkinAt && item.receivedAt < task.visit.checkinAt) || (task.visit.checkoutAt && item.receivedAt > task.visit.checkoutAt)));
  if (evidenceOutOfWindow) { state = "INCONSISTENT"; reason = "证据接收时间不在服务时段内，需要确认"; findings.push("EVIDENCE_TIME_CONFLICT"); }
  // 遛狗：按实时定位轨迹核对时长、累计距离和速度（规则，不依赖模型）
  let walkPointCount = 0;
  if (task.code === "WALK") {
    const contract = await db.careContractV13.findFirst({ where: { orderId: task.orderId, version: task.contractVersion }, select: { content: true } });
    const points = await db.visitTrackPointV13.findMany({ where: { taskId: task.id }, orderBy: { recordedAt: "asc" }, select: { latitude: true, longitude: true, accuracyM: true, recordedAt: true } });
    walkPointCount = points.length;
    const verdict = evaluateWalk(summarizeTrack(points), walkExpectFromContract(contract?.content, task.code, task.subjectKey));
    findings.push(...verdict.findings);
    if (state === "EVIDENCE_SUPPORTED") { state = verdict.state; reason = verdict.reason; }
  }
  // Idempotency key: user branch keeps the material-derived key. Admin branch
  // forces a fresh actual run per admin request, scoped to the acting admin.
  const materialKey = `verification:${task.id}:${createHash("sha256").update(JSON.stringify({ evidenceIds: task.evidences.map((item) => item.id), submission, walkPointCount })).digest("hex")}`;
  const key = adminContext
    ? `${materialKey}:admin:${createHash("sha256").update(`${actorId}:${adminContext.requestKey}`).digest("hex")}`
    : materialKey;
  const prior = await db.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: task.orderId, idempotencyKey: key } } });
  if (prior && typeof prior.payload === "object" && prior.payload && "verificationId" in prior.payload && typeof prior.payload.verificationId === "string") return db.verificationV13.findUniqueOrThrow({ where: { id: prior.payload.verificationId } });
  // 拍摄时间规则（确定性）：前后图必须是不同时间拍的；相机类照片的拍摄时间要与服务器接收时间基本一致。
  const timing = evaluateCaptureTimes(task.evidences);
  findings.push(...timing.findings);
  if (timing.state && state === "EVIDENCE_SUPPORTED") { state = timing.state; reason = timing.reason ?? reason; }
  // 图片内容检查放在幂等判断之后：同一组证据重复触发不会重复调用模型。
  const photos = await inspectTaskPhotos(task, actorId, db);
  const unavailablePhotos = photos.filter((item) => item.mode === "unavailable");
  if (unavailablePhotos.length) findings.push(`VISION_UNAVAILABLE:${unavailablePhotos[0].fallbackReason ?? "UNKNOWN"}（图片内容未经模型核验，只核对了数量、角色和时段）`);
  for (const item of photos.filter((entry) => entry.mode === "model")) {
    // 喂食照片：模型跑了却未能确认食物。绝不据此断定宠物未进食。
    if (isFeedingCheck(item) && item.relevance === "IRRELEVANT") {
      // IRRELEVANT：照片未显示食物，只当作本项图片要求未满足，不覆盖更高的人工复核状态。
      findings.push(`VISION_${item.relevance}:${item.subject}（${item.modelVersion ?? "视觉模型"}；${item.reason}）`);
      if (state === "EVIDENCE_SUPPORTED") { state = "INSUFFICIENT"; reason = "结果照片未显示食物，暂不满足本项图片要求，请补充盛粮后的清晰照片"; }
      continue;
    }
    if (isFeedingCheck(item) && item.relevance === "UNKNOWN") {
      // UNKNOWN：照片内容无法判断，转人工复核，不推断是否已喂食。
      findings.push(`VISION_UNCLEAR:${item.subject}（${item.modelVersion ?? "视觉模型"}；${item.reason}）`);
      if (state === "EVIDENCE_SUPPORTED") { state = "HUMAN_REVIEW"; reason = "照片内容无法判断，等待主人或平台复核，也可补充清晰照片"; }
      continue;
    }
    findings.push(`VISION_${item.relevance}:${item.subject}（${item.modelVersion ?? "视觉模型"}；${item.reason}）`);
    if (item.relevance === "IRRELEVANT" && state === "EVIDENCE_SUPPORTED") { state = "INSUFFICIENT"; reason = `照片中没有明显看到“${item.subject}”，请按要求补拍`; }
  }
  // 洗护美容：服务前后对比（规则已经保证前后图齐全且拍摄时间不同；这里只增补“是不是同一只、有没有可见变化”）
  for (const compare of await compareTaskPhotos(task, actorId, db)) {
    if (compare.mode === "unavailable") { findings.push(`PHOTO_COMPARE_UNAVAILABLE:${compare.fallbackReason ?? "UNKNOWN"}（前后对比未经模型核验，只核对了照片是否齐全和拍摄时间）`); continue; }
    findings.push(`PHOTO_COMPARE:${compare.change}:${compare.sameSubject}（${compare.modelVersion ?? "视觉模型"}；${compare.reason}）`);
    if (state !== "EVIDENCE_SUPPORTED") continue;
    if (compare.sameSubject === "NO") { state = "HUMAN_REVIEW"; reason = "服务前后的照片看起来不是同一只宠物，需要人工确认"; }
    else if (compare.change === "NO_VISIBLE_CHANGE") { state = "INCONSISTENT"; reason = "服务前后的照片看不出明显变化，请确认是否已完成服务，或补拍服务后的照片"; }
  }
  const issueDecision = state !== "EVIDENCE_SUPPORTED" && !existingIssueId
    ? await chooseExceptionAction({ issueType: state === "HUMAN_REVIEW" ? "PET_SAFETY_CONCERN" : "MISSING_EVIDENCE", reason, taskId: task.id, usage: { orderId: task.orderId, userId: actorId } })
    : null;
  const verification = await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${task.orderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${task.id}`}))`;
    const current = await tx.taskV13.findUniqueOrThrow({ where: { id: task.id }, include: { evidences: { where: { withdrawnAt: null }, orderBy: { createdAt: "asc" }, select: { id: true } } } });
    if (JSON.stringify(current.evidences.map(item => item.id)) !== JSON.stringify(task.evidences.map(item => item.id)) || JSON.stringify(jsonRecord(current.submission)) !== JSON.stringify(submission) || current.fulfillmentState === "HUMAN_CONFIRMED" && task.fulfillmentState !== "HUMAN_CONFIRMED") throw new OrderError("CONFLICT", "材料或人工结论已更新，请重新核验");
    if (adminContext) {
      await assertAdminVerificationContext(tx, current, adminContext, actorId);
    } else {
      // 重新鉴权：模型核验耗时较长，期间宠托师可能被解绑/停用或订单状态已结束。
      // 在同一事务锁后重查执行人、profile approved/isListed，并读取锁后的订单状态。
      await providerVisit(current.visitId, actorId, tx);
      const lockedOrder = await tx.order.findUniqueOrThrow({ where: { id: task.orderId }, select: { status: true } });
      if (["COMPLETED", "ARCHIVED", "CANCELLED"].includes(lockedOrder.status)) throw new OrderError("CONFLICT", "订单已结束，不能再执行核验");
      if (!["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(lockedOrder.status)) throw new OrderError("CONFLICT", "当前订单状态不能重新核验任务");
    }
    const prior = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: task.orderId, idempotencyKey: key } } });
    const payload = jsonRecord(prior?.payload);
    if (typeof payload.verificationId === "string") return tx.verificationV13.findUniqueOrThrow({ where: { id: payload.verificationId } });
    const latest = await tx.verificationV13.aggregate({ where: { taskId: task.id }, _max: { version: true } });
    const version = (latest._max.version ?? 0) + 1;
    const saved = await tx.verificationV13.create({ data: { orderId: task.orderId, visitId: task.visitId, taskId: task.id, contractVersion: task.contractVersion, version, evidenceIds: task.evidences.map((item) => item.id), ruleFindings: findings, fulfillmentState: state, reason, recommendedAction: state === "EVIDENCE_SUPPORTED" ? "ACCEPT" : state === "HUMAN_REVIEW" ? "HUMAN_REVIEW" : "REQUEST_RESUBMISSION", traceId: trace() } });
    await tx.taskV13.update({ where: { id: task.id }, data: { fulfillmentState: state } });
    await appendOrderEvent({ orderId: task.orderId, actorId, eventType: "TASK_VERIFIED", payload: { taskId: task.id, verificationId: saved.id, fulfillmentState: state, findings, ...(adminContext ? { actorType: "ADMIN", adminId: actorId, adminReason: adminContext.reason } : {}) }, idempotencyKey: key }, tx);
    // Reconcile task issues atomically under the same task-evidence lock so
    // retries never lose an issue and stale runs never close newer todos.
    if (state !== "EVIDENCE_SUPPORTED") {
      if (existingIssueId) {
        await tx.issueV13.update({ where: { id: existingIssueId }, data: { status: state === "HUMAN_REVIEW" ? "HUMAN_REVIEW" : "WAITING_RESUBMISSION", severity: state === "HUMAN_REVIEW" ? "HIGH" : undefined, parentVerificationId: saved.id, resolution: Prisma.JsonNull } });
      } else {
        const issueType = state === "HUMAN_REVIEW" ? "PET_SAFETY_CONCERN" : "MISSING_EVIDENCE";
        const issueKey = `verification-issue:${saved.id}`;
        const existingIssueEvent = await tx.orderEventV13.findUnique({ where: { orderId_idempotencyKey: { orderId: task.orderId, idempotencyKey: issueKey } } });
        if (!existingIssueEvent) {
          const decision = issueDecision ?? { action: state === "HUMAN_REVIEW" ? "HUMAN_REVIEW" : "REQUEST_RESUBMISSION", instruction: reason, mode: "rule" };
          const humanReview = decision.action === "HUMAN_REVIEW" || state === "HUMAN_REVIEW";
          const issue = await tx.issueV13.create({ data: { orderId: task.orderId, taskId: task.id, type: issueType, severity: humanReview ? "HIGH" : "MEDIUM", reason: decision.instruction, status: humanReview ? "HUMAN_REVIEW" : "WAITING_RESUBMISSION", parentVerificationId: saved.id } });
          await tx.orderEventV13.create({ data: { orderId: task.orderId, actorId, eventType: "ISSUE_OPENED", payload: { issueId: issue.id, taskId: task.id, type: issueType, reason: decision.instruction, action: decision.action, modelMode: decision.mode, ...(adminContext ? { actorType: "ADMIN", adminId: actorId } : {}) }, idempotencyKey: issueKey, traceId: trace() } });
          const order = await tx.order.findUniqueOrThrow({ where: { id: task.orderId }, select: { ownerId: true } });
          await tx.notificationV13.create({ data: { userId: order.ownerId, orderId: task.orderId, issueId: issue.id, type: issueType === "PET_SAFETY_CONCERN" ? "PET_SAFETY_CONCERN" : "EVIDENCE_FIX_REQUIRED", priority: humanReview ? "HIGH" : "NORMAL", message: decision.instruction, traceId: trace() } });
        }
      }
    } else if (existingIssueId) {
      await tx.issueV13.update({ where: { id: existingIssueId }, data: { status: "RESOLVED", resolution: { verificationId: saved.id } } });
    } else {
      await tx.issueV13.updateMany({ where: { taskId: task.id, type: { in: ["MISSING_EVIDENCE", "PET_SAFETY_CONCERN", "EVIDENCE_CAPTURE_UNAVAILABLE", "LOCATION_CONFLICT"] }, status: { in: ["OPEN", "WAITING_RESUBMISSION", "RECHECKING"] } }, data: { status: "RESOLVED", resolution: { verificationId: saved.id } } });
      await tx.issueV13.updateMany({ where: { taskId: task.id, type: { in: ["MISSING_EVIDENCE", "PET_SAFETY_CONCERN"] }, status: "HUMAN_REVIEW", parentVerificationId: { not: null } }, data: { status: "RESOLVED", resolution: { verificationId: saved.id } } });
    }
    return saved;
  });
  return verification;
}

export async function verifyTask(taskId: string, actorId: string, db: Db = defaultPrisma, existingIssueId?: string) {
  return runTaskVerification(taskId, actorId, db, existingIssueId);
}

export async function verifyTaskForAdmin(input: { taskId: string; orderId: string; adminId: string; reason: string; requestKey: string }, db: Db = defaultPrisma) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new OrderError("INVALID_INPUT", "请填写 3～500 字的重验原因");
  if (!/^[A-Za-z0-9_:\-]{8,100}$/.test(input.requestKey)) throw new OrderError("INVALID_INPUT", "重验请求编号无效");
  return runTaskVerification(input.taskId, input.adminId, db, undefined, { orderId: input.orderId, reason, requestKey: input.requestKey });
}

/**
 * 主人确认：AI/规则核验没通过（证据不足、与约定不一致、需人工复核）时，以主人自己的判断为准。
 * 只有订单主人能做；任务要已提交；会把该任务的未解决工单标为已解决（记录“主人确认”），任务状态记为 HUMAN_CONFIRMED，
 * 并写入事件留痕。服务方之后补传新证据会重新核验，覆盖这次确认。
 */
/** 报告失效事件：同一 reportId 全生命周期只允许一次（幂等键不含 cause），载荷带 reportId/version/cause/taskId，供读取侧判定草案有效性。 */
function reportInvalidationPayload(report: { id: string; version: number }, cause: string, taskId?: string) {
  return { reportId: report.id, version: report.version, cause, ...(taskId ? { taskId } : {}) };
}
async function invalidateDraftReports(tx: Prisma.TransactionClient, orderId: string, cause: string, taskId?: string, keepDraftId?: string) {
  const drafts = await tx.reportV13.findMany({ where: { orderId, status: "DRAFT" }, select: { id: true, version: true } });
  if (!drafts.length) return;
  // A report can be invalidated at most once; never append a second REPORT_SUPERSEDED for an id that already has one.
  const alreadySuperseded = await supersededDraftIds(tx, orderId);
  for (const draft of drafts) {
    // Never invalidate the draft we just created / are about to keep.
    if (keepDraftId && draft.id === keepDraftId) continue;
    if (alreadySuperseded.has(draft.id)) continue;
    await appendOrderEvent({ orderId, eventType: "REPORT_SUPERSEDED", payload: reportInvalidationPayload(draft, cause, taskId), idempotencyKey: `report-superseded:${draft.id}` }, tx);
  }
}
/** 已失效的草案版本集合（按 reportId 读取 REPORT_SUPERSEDED 事件）。 */
async function supersededDraftIds(db: Db | Prisma.TransactionClient, orderId: string) {
  const events = await db.orderEventV13.findMany({ where: { orderId, eventType: "REPORT_SUPERSEDED" }, select: { payload: true } });
  const ids = new Set<string>();
  for (const event of events) { const reportId = jsonRecord(event.payload).reportId; if (typeof reportId === "string") ids.add(reportId); }
  return ids;
}
/** 草案是否仍然有效：未被 REPORT_SUPERSEDED 标记，且仍是该订单最高版本。 */
function draftIsUsable(draft: { id: string; version: number }, superseded: Set<string>, latestVersion: number) {
  return !superseded.has(draft.id) && draft.version === latestVersion;
}

/** 读取当前有效的草案：跳过已失效的旧草案，返回最新且未失效的 DRAFT。 */
async function currentDraftReport(orderId: string, db: Db | Prisma.TransactionClient) {
  const superseded = await supersededDraftIds(db, orderId);
  const latest = await db.reportV13.findFirst({ where: { orderId }, orderBy: { version: "desc" }, select: { version: true } });
  const latestVersion = latest?.version ?? 0;
  const draft = await db.reportV13.findFirst({ where: { orderId, status: "DRAFT" }, orderBy: { version: "desc" } });
  return draft && draftIsUsable(draft, superseded, latestVersion) ? draft : null;
}

export async function ownerConfirmTask(input: { taskId: string; ownerId: string; note?: string }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, select: { id: true, orderId: true } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  const note = input.note?.trim().slice(0, 200) || undefined;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${task.orderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${task.id}`}))`;
    // Re-read after the locks: ownership, status, evidence and prior state must
    // reflect the latest committed row, never the pre-lock snapshot.
    const current = await tx.taskV13.findUniqueOrThrow({ where: { id: task.id }, include: { order: { select: { ownerId: true, status: true } }, evidences: { where: { withdrawnAt: null }, select: { id: true } } } });
    if (current.order.ownerId !== input.ownerId) throw new OrderError("FORBIDDEN", "只有订单宠主可以确认任务");
    if (["CANCELLED", "COMPLETED", "ARCHIVED"].includes(current.order.status)) throw new OrderError("CONFLICT", "订单已结束，不能再改任务确认");
    // 以主人为准：AI 核验只是参考，主人看过材料后可以对任何一项选择“通过”（不管 AI 通过与否）；没有任何提交或照片的任务没有可看的东西
    if (current.status !== "SUBMITTED" && !current.evidences.length && current.fulfillmentState !== "HUMAN_CONFIRMED") throw new OrderError("CONFLICT", "宠托师还没有提交这项任务，暂时不能通过");
    // 幂等：主人已确认过，且没有新的未结、需要本次确认处理的工单（没有新材料新问题），重复点击不应产生副作用或重复留痕。
    const resolved = await tx.issueV13.findMany({ where: { taskId: current.id, status: { not: "RESOLVED" } }, select: { id: true, type: true } });
    const resolvableTypes = new Set(["MISSING_EVIDENCE", "PET_SAFETY_CONCERN", "EVIDENCE_CAPTURE_UNAVAILABLE", "OWNER_REJECTED"]);
    const resolvableIds = resolved.filter((issue) => resolvableTypes.has(issue.type)).map((issue) => issue.id);
    if (current.fulfillmentState === "HUMAN_CONFIRMED" && resolvableIds.length === 0) return current;
    // 主人在宠托师点“提交”之前就看过照片并通过：这项任务视为已完成，宠托师不必再提交（HUMAN_CONFIRMED 已是确认动作，有证据即可合法不经 sitter submit）
    const updated = await tx.taskV13.update({ where: { id: current.id }, data: { fulfillmentState: "HUMAN_CONFIRMED", ...(current.status !== "SUBMITTED" ? { status: "SUBMITTED", submittedAt: current.submittedAt ?? new Date() } : {}) } });
    if (resolvableIds.length) {
      await tx.issueV13.updateMany({ where: { id: { in: resolvableIds }, status: { not: "RESOLVED" } }, data: { status: "RESOLVED", resolution: { ownerOverride: true, by: input.ownerId, at: new Date().toISOString(), ...(note ? { note } : {}) } } });
    }
    // 旧的报告草案引用了未通过的核验：保留草案与快照，追加失效事件，按最新状态重新生成
    await invalidateDraftReports(tx, current.orderId, "OWNER_CONFIRMED_TASK", current.id);
    await appendOrderEvent({ orderId: current.orderId, actorId: input.ownerId, eventType: "OWNER_CONFIRMED_TASK", payload: { taskId: current.id, previousState: current.fulfillmentState, ...(note ? { note } : {}) }, idempotencyKey: `owner-confirm:${current.id}:${current.fulfillmentState}:${current.updatedAt.getTime()}` }, tx);
    return updated;
  });
}

/**
 * 主人“不通过”：看过照片和记录觉得没做到位。
 * - 服务进行中：任务退回“待提交”，开一张等待补交的问题，宠托师重做后再提交，主人再决定；
 * - 服务已签退（宠托师不能再提交）：开一张转人工的问题，由平台人工处理，订单不能验收。
 * 主人的判断以文字留痕；AI 核验仍然只是参考。
 */
export async function ownerRejectTask(input: { taskId: string; ownerId: string; note?: string; by?: "OWNER" | "AI" }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { order: { select: { ownerId: true, status: true } }, evidences: { where: { withdrawnAt: null }, select: { id: true } } } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  if (task.order.ownerId !== input.ownerId) throw new OrderError("FORBIDDEN", "只有订单宠主可以评判任务");
  if (["CANCELLED", "COMPLETED", "ARCHIVED"].includes(task.order.status)) throw new OrderError("CONFLICT", "订单已结束，不能再改任务评判");
  if (task.status !== "SUBMITTED" && !task.evidences.length) throw new OrderError("CONFLICT", "宠托师还没有提交这项任务，暂时不能评判");
  const note = input.note?.trim().slice(0, 200) || undefined;
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${task.orderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${task.id}`}))`;
    // Re-read after the locks: ownership, order status, task status and
    // evidence presence drive the latest decision and issue reason.
    const current = await tx.taskV13.findUniqueOrThrow({ where: { id: task.id }, include: { order: { select: { ownerId: true, status: true } }, evidences: { where: { withdrawnAt: null }, select: { id: true } } } });
    if (current.order.ownerId !== input.ownerId) throw new OrderError("FORBIDDEN", "只有订单宠主可以评判任务");
    if (["CANCELLED", "COMPLETED", "ARCHIVED"].includes(current.order.status)) throw new OrderError("CONFLICT", "订单已结束，不能再改任务评判");
    if (current.status !== "SUBMITTED" && !current.evidences.length) throw new OrderError("CONFLICT", "宠托师还没有提交这项任务，暂时不能评判");
    const inProgress = current.order.status === "IN_PROGRESS";
    const reason = `${input.by === "AI" ? "按主人的选择，AI 判定未通过" : "主人未通过"}${note ? `：${note}` : ""}${inProgress ? "。请重新拍摄或补充后再提交" : "。已转平台人工处理"}`;
    const updated = await tx.taskV13.update({ where: { id: current.id }, data: inProgress ? { fulfillmentState: "INSUFFICIENT", status: "PENDING", submittedAt: null } : { fulfillmentState: "INSUFFICIENT" } });
    await tx.issueV13.updateMany({ where: { taskId: current.id, type: "OWNER_REJECTED", status: { not: "RESOLVED" } }, data: { status: "RESOLVED", resolution: { superseded: true } } });
    await tx.issueV13.create({ data: { orderId: current.orderId, taskId: current.id, type: "OWNER_REJECTED", severity: "HIGH", reason, status: inProgress ? "WAITING_RESUBMISSION" : "HUMAN_REVIEW", assignedTo: inProgress ? "SITTER" : "ADMIN" } });
    await invalidateDraftReports(tx, current.orderId, "OWNER_REJECTED_TASK", current.id);
    await appendOrderEvent({ orderId: current.orderId, actorId: input.ownerId, eventType: "OWNER_REJECTED_TASK", payload: { taskId: current.id, previousState: current.fulfillmentState, orderStatus: current.order.status, by: input.by ?? "OWNER", ...(note ? { note } : {}) }, idempotencyKey: `owner-reject:${current.id}:${Date.now()}` }, tx);
    return updated;
  });
  // 知识库闭环：主人写了不通过的理由，记成待处理信号（兽医可据此起草“照片核验判据”卡片）；失败不影响评判本身
  if (note && input.by !== "AI") {
    try {
      const { recordKnowledgeSignal } = await import("@/server/knowledge/store");
      await recordKnowledgeSignal({ type: "OWNER_REJECT", text: `「${task.title}」主人未通过：${note}`, detail: { taskTitle: task.title, note }, orderId: task.orderId, taskId: task.id, dedupeKey: `owner-reject:${task.id}:${note}` }, db);
    } catch { /* 信号只是辅助，记录失败不影响主流程 */ }
  }
  return result;
}

/**
 * 主人选择“AI 自行判定”：以 AI 的核验结论为准。
 * - AI 已核验：相符 → 这项算通过；没通过 → 按“不通过”处理（进行中退回重做，已签退转人工）；
 * - AI 还没核验完：记下主人的选择，核验一完成就自动按结论处理（见 applyOwnerDelegation）。
 */
export async function ownerDelegateTask(input: { taskId: string; ownerId: string }, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: input.taskId }, include: { order: { select: { ownerId: true, status: true } }, evidences: { where: { withdrawnAt: null }, select: { id: true } } } });
  if (!task) throw new OrderError("NOT_FOUND", "任务不存在");
  if (task.order.ownerId !== input.ownerId) throw new OrderError("FORBIDDEN", "只有订单宠主可以评判任务");
  if (["CANCELLED", "COMPLETED", "ARCHIVED"].includes(task.order.status)) throw new OrderError("CONFLICT", "订单已结束，不能再改任务评判");
  if (task.status !== "SUBMITTED" && !task.evidences.length) throw new OrderError("CONFLICT", "宠托师还没有提交这项任务，暂时不能评判");
  await appendOrderEvent({ orderId: task.orderId, actorId: input.ownerId, eventType: "OWNER_DELEGATED_TO_AI", payload: { taskId: task.id }, idempotencyKey: `owner-delegate:${task.id}:${Date.now()}` }, db);
  return applyOwnerDelegation(task.id, db);
}

/** 主人把这项交给 AI 判定、且还没处理过：AI 已有结论就按结论处理；没有就继续等。核验完成后调用。 */
export async function applyOwnerDelegation(taskId: string, db: Db = defaultPrisma): Promise<{ status: "NONE" | "WAITING_AI" | "AI_PASS" | "AI_REJECT" | "DECIDED" }> {
  const task = await db.taskV13.findUnique({ where: { id: taskId }, include: { order: { select: { ownerId: true, status: true } }, verifications: { orderBy: { version: "desc" }, take: 1 } } });
  if (!task) return { status: "NONE" };
  const delegated = await db.orderEventV13.findFirst({ where: { orderId: task.orderId, eventType: "OWNER_DELEGATED_TO_AI", payload: { path: ["taskId"], equals: taskId } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (!delegated) return { status: "NONE" };
  const applied = await db.orderEventV13.findFirst({ where: { orderId: task.orderId, eventType: "OWNER_DELEGATION_APPLIED", payload: { path: ["taskId"], equals: taskId }, createdAt: { gte: delegated.createdAt } }, select: { id: true } });
  if (applied) return { status: "DECIDED" };
  const openRejection = await db.issueV13.count({ where: { taskId, type: "OWNER_REJECTED", status: { not: "RESOLVED" } } });
  if (task.fulfillmentState === "HUMAN_CONFIRMED" || openRejection) return { status: "DECIDED" };
  const verification = task.verifications[0];
  if (!verification || task.fulfillmentState === "SELF_REPORTED") return { status: "WAITING_AI" };
  const passed = task.fulfillmentState === "EVIDENCE_SUPPORTED";
  await appendOrderEvent({ orderId: task.orderId, actorId: task.order.ownerId, eventType: "OWNER_DELEGATION_APPLIED", payload: { taskId, verdict: passed ? "PASS" : "FAIL", state: task.fulfillmentState }, idempotencyKey: `owner-delegation-applied:${taskId}:${verification.id}` }, db);
  if (passed) {
    if (task.status !== "SUBMITTED") await db.taskV13.update({ where: { id: taskId }, data: { status: "SUBMITTED", submittedAt: task.submittedAt ?? new Date() } });
    return { status: "AI_PASS" };
  }
  const reason = typeof verification.reason === "string" ? verification.reason.slice(0, 120) : undefined;
  await ownerRejectTask({ taskId, ownerId: task.order.ownerId, note: reason, by: "AI" }, db).catch(() => undefined);
  return { status: "AI_REJECT" };
}

/**
 * 服务方撤销一张已上传的照片（拍错了、传错了）：只能在上门服务进行中、由本单服务方操作。
 * 保留证据记录及原件，标记撤回并留痕；已撤回材料不再参与后续核验。
 */
export async function withdrawEvidence(input: { evidenceId: string; actorId: string; reason?: string }, db: Db = defaultPrisma) {
  const rawReason = input.reason?.trim();
  if (input.reason !== undefined && !rawReason) throw new OrderError("CONFLICT", "请填写撤回原因");
  const withdrawalReason = rawReason ?? "宠托师撤回错图";
  if (withdrawalReason.length > 500) throw new OrderError("CONFLICT", "撤回原因过长（最多 500 字）");
  const initial = await db.evidenceV13.findUnique({ where: { id: input.evidenceId }, include: { task: true } });
  if (!initial) throw new OrderError("NOT_FOUND", "照片不存在");
  await providerVisit(initial.visitId, input.actorId, db, { requireInProgress: true });
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${initial.orderId} FOR UPDATE`;
    // Serialize concurrent withdrawals per task to keep one logical withdrawal.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${initial.taskId}`}))`;
    const evidence = await tx.evidenceV13.findUnique({ where: { id: input.evidenceId }, include: { task: true } });
    if (!evidence) throw new OrderError("NOT_FOUND", "照片不存在");
    // Recheck provider legitimacy after the lock to avoid a late-checkout race.
    await providerVisit(evidence.visitId, input.actorId, tx, { requireInProgress: true });
    if (evidence.withdrawnAt) {
      // Idempotent: a prior withdrawal keeps its stored metadata untouched.
      return {
        evidenceId: evidence.id,
        taskId: evidence.taskId,
        withdrawnAt: evidence.withdrawnAt,
        withdrawnById: evidence.withdrawnById,
        withdrawalReason: evidence.withdrawalReason,
      };
    }
    const withdrawnAt = new Date();
    await tx.evidenceV13.update({
      where: { id: evidence.id },
      data: { withdrawnAt, withdrawnById: input.actorId, withdrawalReason },
    });
    const previous = await tx.verificationV13.findFirst({ where: { taskId: evidence.taskId }, orderBy: { version: "desc" }, select: { version: true } });
    const active = await tx.evidenceV13.findMany({ where: { taskId: evidence.taskId, withdrawnAt: null }, select: { id: true } });
    await tx.verificationV13.create({ data: {
      orderId: evidence.orderId, visitId: evidence.visitId, taskId: evidence.taskId,
      contractVersion: evidence.task.contractVersion, version: (previous?.version ?? 0) + 1,
      evidenceIds: active.map(item => item.id), ruleFindings: ["EVIDENCE_WITHDRAWN"],
      fulfillmentState: "INSUFFICIENT", reason: "材料已撤回，请重新上传并提交任务记录",
      recommendedAction: "REQUEST_RESUBMISSION", traceId: trace(),
    } });
    // Reset the task back to pending; evidence rows and files are preserved for audit.
    await tx.taskV13.update({ where: { id: evidence.taskId }, data: { status: "PENDING", submittedAt: null, submission: Prisma.DbNull, fulfillmentState: "SELF_REPORTED" } });
    await appendOrderEvent({ orderId: evidence.orderId, actorId: input.actorId, eventType: "EVIDENCE_WITHDRAWN", payload: { taskId: evidence.taskId, evidenceId: evidence.id, role: evidence.evidenceRole, sha256: evidence.sha256, withdrawalReason, withdrawnAt: withdrawnAt.toISOString(), withdrawnById: input.actorId }, idempotencyKey: `evidence-withdrawn:${evidence.id}` }, tx);
    return { evidenceId: evidence.id, taskId: evidence.taskId, withdrawnAt, withdrawnById: input.actorId, withdrawalReason };
  });
}

export async function recheckIssue(issueId: string, actorId: string, db: Db = defaultPrisma) {
  const issue = await db.issueV13.findUnique({ where: { id: issueId }, select: { id: true, orderId: true, taskId: true, status: true, resubmissionCount: true } });
  if (!issue?.taskId) throw new OrderError("NOT_FOUND", "补证工单不存在");
  const order = await db.order.findUniqueOrThrow({ where: { id: issue.orderId }, select: { providerId: true } });
  const profile = await db.providerProfile.findFirst({ where: { id: order.providerId ?? "", userId: actorId }, select: { id: true } });
  if (!profile) throw new OrderError("FORBIDDEN", "只有本订单服务方可以补证");
  const reservation = await db.$transaction(async (tx) => {
    const current = await tx.issueV13.findUniqueOrThrow({ where: { id: issue.id }, select: { resubmissionCount: true, orderId: true, taskId: true, status: true } });
    const nextAttempt = current.resubmissionCount + 1;
    if (nextAttempt > 2) {
      const escalated = await tx.issueV13.update({ where: { id: issue.id }, data: { status: "HUMAN_REVIEW", severity: "HIGH", resubmissionCount: nextAttempt, reason: "补证超过两次，转人工复核" } });
      const order = await tx.order.findUniqueOrThrow({ where: { id: current.orderId }, select: { ownerId: true } });
      await tx.notificationV13.create({ data: { userId: order.ownerId, orderId: current.orderId, issueId: issue.id, type: "HUMAN_REVIEW_REQUIRED", priority: "HIGH", message: "同一工单补证超过两次，已转人工复核", traceId: trace() } });
      return { escalated, taskId: current.taskId };
    }
    await tx.issueV13.update({ where: { id: issue.id }, data: { status: "RECHECKING", resubmissionCount: nextAttempt } });
    return { escalated: null, taskId: current.taskId };
  });
  if (reservation.escalated) return reservation.escalated;
  if (!reservation.taskId) throw new OrderError("NOT_FOUND", "补证工单没有关联任务");
  const verification = await verifyTask(reservation.taskId, actorId, db, issue.id);
  if (verification.fulfillmentState !== "EVIDENCE_SUPPORTED") await db.issueV13.update({ where: { id: issue.id }, data: { status: "WAITING_RESUBMISSION", resolution: { verificationId: verification.id } } });
  if (verification.fulfillmentState === "EVIDENCE_SUPPORTED") await appendOrderEvent({ orderId: issue.orderId, actorId, eventType: "ISSUE_RESOLVED", payload: { issueId: issue.id, verificationId: verification.id }, idempotencyKey: `issue-resolved:${issue.id}:${verification.id}` }, db);
  return verification;
}

function canonicalReportFacts(
  contractVersion: number,
  items: Array<{ taskId: string; evidenceIds: string[]; verificationIds: string[]; issueIds: string[]; fulfillmentState: string }>,
) {
  return JSON.stringify({
    contractVersion,
    items: [...items]
      .map((item) => ({
        taskId: item.taskId,
        evidenceIds: [...item.evidenceIds].sort(),
        verificationIds: [...item.verificationIds].sort(),
        issueIds: [...item.issueIds].sort(),
        fulfillmentState: item.fulfillmentState,
      }))
      .sort((a, b) => a.taskId.localeCompare(b.taskId)),
  });
}

export async function draftFulfillmentReport(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { visitsV13: { include: { tasks: { orderBy: [{ sequenceNo: "asc" }, { id: "asc" }], include: { evidences: { where: { withdrawnAt: null }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }] }, issues: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] }, verifications: { orderBy: { version: "desc" }, take: 1 } } } } }, contracts: { where: { approvalStatus: "ACTIVE" }, orderBy: { version: "desc" }, take: 1 } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const isOwner = order.ownerId === actorId; const isProvider = order.sitterId === actorId;
  if (!isOwner && !isProvider) throw new OrderError("FORBIDDEN", "无权查看报告");
  const visit = order.visitsV13[0]; if (!visit) throw new OrderError("CONFLICT", "上门任务尚未生成");
  const contractVersion = order.contracts[0]?.version ?? visit.tasks[0]?.contractVersion ?? 1;
  const items = visit.tasks.map((task) => { const verification = task.verifications[0]; const unresolved = task.issues.some((issue) => issue.status !== "RESOLVED"); const fulfillmentState = task.fulfillmentState === "HUMAN_CONFIRMED" ? "HUMAN_CONFIRMED" : unresolved && verification?.fulfillmentState === "EVIDENCE_SUPPORTED" ? "HUMAN_REVIEW" : verification?.fulfillmentState ?? task.fulfillmentState; return { taskId: task.id, evidenceIds: task.evidences.map((item) => item.id), verificationIds: verification ? [verification.id] : [], issueIds: task.issues.map((item) => item.id), fulfillmentState, ...(task.fulfillmentState === "HUMAN_CONFIRMED" ? { note: "AI 核验未完全通过，主人已确认这项服务（以主人判断为准）" } : unresolved ? { note: "存在未解决工单，需人工处理后再判断" } : verification?.reason ? { note: verification.reason } : {}) }; });
  const targetFacts = canonicalReportFacts(contractVersion, items);
  const existing = await currentDraftReport(orderId, db);
  if (existing) {
    const prior = reportSnapshotSchema.safeParse(existing.snapshot);
    if (prior.success && canonicalReportFacts(prior.data.contractVersion, prior.data.items) === targetFacts) return existing;
  }
  const summary = await generateReportSummary({ items: items.map((item) => ({ taskId: item.taskId, fulfillmentState: item.fulfillmentState, note: item.note, issueCount: item.issueIds.length })), usage: { orderId, userId: actorId } });
  const snapshot = await validateFulfillmentReportSnapshot(orderId, { orderId, contractVersion, items, state: "DRAFT", generatedAt: new Date().toISOString(), summary: summary.summary, generationMode: summary.mode }, db);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const latestDraft = await currentDraftReport(orderId, tx);
    if (latestDraft) {
      const prior = reportSnapshotSchema.safeParse(latestDraft.snapshot);
      if (prior.success && canonicalReportFacts(prior.data.contractVersion, prior.data.items) === canonicalReportFacts(contractVersion, snapshot.items)) return latestDraft;
    }
    const latest = await tx.reportV13.findFirst({ where: { orderId }, orderBy: { version: "desc" }, select: { version: true } });
    // 新草案一律基于数据库全部历史最大版本递增；先失效旧的有效草案，不误伤 ACCEPTED 或本次即将创建的草案。
    const nextVersion = (latest?.version ?? 0) + 1;
    await invalidateDraftReports(tx, orderId, "REPORT_SUPERSEDED_BY_NEW_DRAFT");
    return tx.reportV13.create({ data: { orderId, contractVersion, snapshot: snapshot as unknown as Prisma.InputJsonValue, status: "DRAFT", version: nextVersion } });
  });
}

/** Validate every report reference against the same order before persistence.
 * Reports must never contain a guessed evidence, verification or issue ID. */
export async function validateFulfillmentReportSnapshot(orderId: string, rawSnapshot: unknown, db: Prisma.TransactionClient = defaultPrisma) {
  const snapshot = reportSnapshotSchema.parse(rawSnapshot);
  if (snapshot.orderId !== orderId) throw new OrderError("CONFLICT", "报告订单引用不一致");
  const tasks = await db.taskV13.findMany({ where: { orderId }, include: { evidences: { select: { id: true } }, issues: { select: { id: true } }, verifications: { select: { id: true } } } });
  const taskIds = new Set(tasks.map((task) => task.id));
  const references = new Map(tasks.map((task) => [task.id, {
    evidenceIds: new Set(task.evidences.map((evidence) => evidence.id)),
    issueIds: new Set(task.issues.map((issue) => issue.id)),
    verificationIds: new Set(task.verifications.map((verification) => verification.id)),
  }]));
  for (const item of snapshot.items) {
    const refs = references.get(item.taskId);
    if (!taskIds.has(item.taskId) || !refs || item.evidenceIds.some((id) => !refs.evidenceIds.has(id)) || item.issueIds.some((id) => !refs.issueIds.has(id)) || item.verificationIds.some((id) => !refs.verificationIds.has(id))) throw new OrderError("CONFLICT", "报告包含不存在或不属于本任务的记录引用");
  }
  return snapshot;
}

export async function acceptFulfillmentReport(reportId: string, ownerId: string, db: Db = defaultPrisma) {
  const initial = await db.reportV13.findUnique({ where: { id: reportId }, select: { id: true, orderId: true } });
  if (!initial) throw new OrderError("NOT_FOUND", "报告不存在");
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${initial.orderId} FOR UPDATE`;
    const report = await tx.reportV13.findUnique({ where: { id: reportId }, include: { order: true } });
    if (!report) throw new OrderError("NOT_FOUND", "报告不存在");
    if (report.order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有订单宠主可以验收");
    if (report.status === "ACCEPTED") return report;
    if (report.status !== "DRAFT") throw new OrderError("CONFLICT", "当前报告状态不能验收");
    // 已失效的草案不可验收：必须基于最新有效草案验收。
    if (!draftIsUsable({ id: report.id, version: report.version }, await supersededDraftIds(tx, report.orderId), (await tx.reportV13.findFirst({ where: { orderId: report.orderId }, orderBy: { version: "desc" }, select: { version: true } }))?.version ?? 0)) {
      throw new OrderError("CONFLICT", "该报告草案已失效，请刷新后验收最新版本");
    }
    if (report.order.status === "CANCELLED") throw new OrderError("CONFLICT", "已取消订单不能验收或计费");
    if (!["SUBMITTED", "ACCEPTANCE_PENDING"].includes(report.order.status)) throw new OrderError("CONFLICT", "当前订单状态不能验收服务报告");
    const alreadyAccepted = await tx.reportV13.count({ where: { orderId: report.orderId, status: "ACCEPTED" } });
    if (alreadyAccepted) throw new OrderError("CONFLICT", "该订单已有已验收报告，不能重复验收旧版本");
    const latestReport = await tx.reportV13.findFirst({ where: { orderId: report.orderId }, orderBy: { version: "desc" }, select: { id: true, version: true } });
    if (latestReport && latestReport.version > report.version) throw new OrderError("CONFLICT", "报告已有更新版本，请刷新后验收最新版本");
    const snapshot = await validateFulfillmentReportSnapshot(report.orderId, report.snapshot, tx);
    // Lock the tasks referenced by the snapshot plus every live task of this order so the
    // live-record gate below cannot race a concurrent reverify/owner action.
    const liveTaskIds = (await tx.taskV13.findMany({ where: { orderId: report.orderId }, select: { id: true } })).map((t) => t.id);
    const taskIds = [...new Set([...snapshot.items.map((item) => item.taskId), ...liveTaskIds])].sort();
    for (const tid of taskIds) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${tid}`}))`;
    // Lock-first read of the order's real tasks and unresolved issues. The snapshot is
    // only a submission artifact; acceptance must be judged on live records.
    const liveTasks = await tx.taskV13.findMany({
      where: { orderId: report.orderId },
      orderBy: [{ sequenceNo: "asc" }, { id: "asc" }],
      select: {
        id: true, code: true, status: true, submittedAt: true, fulfillmentState: true,
        visit: { select: { checkinAt: true, checkoutAt: true } },
        evidences: { where: { withdrawnAt: null }, select: { id: true } },
        verifications: { orderBy: { version: "desc" }, take: 1, select: { id: true, fulfillmentState: true } },
        issues: { select: { id: true, type: true, status: true } },
      },
    });
    const snapshotByTask = new Map(snapshot.items.map((item) => [item.taskId, item]));
    for (const snapshotItem of snapshot.items) {
      if (!liveTasks.some((task) => task.id === snapshotItem.taskId)) throw new OrderError("CONFLICT", "报告引用了不属于本订单的任务，请重新生成报告后再验收");
    }
    // Order-level unresolved issues (taskId is null) never surface through a task
    // row, so read and gate them explicitly before any per-task short-circuit.
    const orderIssues = await tx.issueV13.findMany({
      where: { orderId: report.orderId, taskId: null, status: { not: "RESOLVED" } },
      select: { id: true, type: true, status: true },
    });
    const orderBlockingTypes = new Set(["OWNER_REJECTED", "PET_SAFETY_CONCERN", "EVIDENCE_CAPTURE_UNAVAILABLE", "MISSING_EVIDENCE"]);
    if (orderIssues.some((issue) => orderBlockingTypes.has(issue.type))) throw new OrderError("CONFLICT", "存在未解决的订单级工单，请先处理后再验收");
    for (const task of liveTasks) {
      const unresolved = task.issues.filter((issue) => issue.status !== "RESOLVED");
      // Any unresolved OWNER_REJECTED blocks regardless of the task's fulfillmentState;
      // a HUMAN_CONFIRMED task can still carry a later rejection that must be handled.
      if (unresolved.some((issue) => issue.type === "OWNER_REJECTED")) throw new OrderError("CONFLICT", "存在主人未通过且未解决的工单，请先处理后再验收");
      // Any unresolved safety / evidence issue blocks acceptance regardless of the
      // exact non-RESOLVED status (HUMAN_REVIEW, OPEN, WAITING_RESUBMISSION, ...).
      // It must be judged before the HUMAN_CONFIRMED short-circuit below.
      const blockingTypes = new Set(["PET_SAFETY_CONCERN", "EVIDENCE_CAPTURE_UNAVAILABLE", "MISSING_EVIDENCE"]);
      if (unresolved.some((issue) => blockingTypes.has(issue.type))) throw new OrderError("CONFLICT", "存在待人工复核的安全或证据工单，不能验收");
      const latest = task.verifications[0];
      const latestId = latest?.id ?? null;
      const latestState = latest?.fulfillmentState ?? null;
      const snapshotItem = snapshotByTask.get(task.id);
      if (snapshotItem && latestId && !snapshotItem.verificationIds.includes(latestId)) {
        throw new OrderError("CONFLICT", "任务核验记录已更新，请重新生成报告后再验收");
      }
      if (snapshotItem && snapshotItem.fulfillmentState === "HUMAN_CONFIRMED" && task.fulfillmentState !== "HUMAN_CONFIRMED") {
        throw new OrderError("CONFLICT", "任务主人确认状态已变更，请重新生成报告后再验收");
      }
      if (task.code === "CHECKIN" || task.code === "CHECKOUT") {
        // Check-in/out gates pass on real visit attendance, not on a verification row.
        const visit = task.visit;
        const attended = task.code === "CHECKIN" ? Boolean(visit.checkinAt) : Boolean(visit.checkinAt && visit.checkoutAt);
        if (!attended) throw new OrderError("CONFLICT", task.code === "CHECKIN" ? "签到记录缺失，不能验收" : "签退记录缺失，不能验收");
        continue;
      }
      if (task.fulfillmentState === "HUMAN_CONFIRMED") {
        if (!task.submittedAt && task.evidences.length === 0) throw new OrderError("CONFLICT", "主人确认的任务缺少提交或证据记录，不能验收");
        continue;
      }
      if (!task.submittedAt) throw new OrderError("CONFLICT", "仍有任务未提交，不能验收");
      if (latestState !== "EVIDENCE_SUPPORTED") {
        throw new OrderError("CONFLICT", latestState === null
          ? "任务尚未核验，不能验收"
          : "任务核验未通过（证据不足、与约定不一致或需人工复核），不能验收");
      }
    }
    const evidenceIds = snapshot.items.flatMap((item) => item.evidenceIds);
    if (evidenceIds.length) {
      const withdrawn = await tx.evidenceV13.count({ where: { id: { in: evidenceIds }, orderId: report.orderId, withdrawnAt: { not: null } } });
      if (withdrawn) throw new OrderError("CONFLICT", "报告引用了已撤回材料，请重新生成报告后验收");
    }
    const next = await tx.reportV13.update({ where: { id: report.id }, data: { status: "ACCEPTED", acceptedBy: ownerId, acceptedAt: new Date() } });
    if (report.order.status === "SUBMITTED") await tx.order.update({ where: { id: report.orderId }, data: { status: "ACCEPTANCE_PENDING" } });
    await tx.orderEventV13.create({ data: { orderId: report.orderId, actorId: ownerId, eventType: "REPORT_ACCEPTED", payload: { reportId: report.id, version: report.version }, traceId: trace(), idempotencyKey: `report-accepted:${report.id}` } });
    await tx.order.update({ where: { id: report.orderId }, data: { status: "COMPLETED" } });
    await recordPetEvent(tx, { petId: report.order.petId, type: "service_completed", refType: "Order", refId: report.orderId, occurredAt: new Date(), visibility: "PRIVATE" });
    const feeType = report.order.source === "MERCHANT_OWNED" ? "TOOL_FEE" : "PLATFORM_COMMISSION";
    const fee = report.order.source === "MERCHANT_OWNED" ? 200 : Math.round((report.order.priceCents ?? 0) * 0.15);
    await tx.billingEntryV13.upsert({ where: { orderId_feeType: { orderId: report.orderId, feeType } }, create: { orderId: report.orderId, feeType, grossAmountCents: report.order.priceCents ?? 0, platformFeeCents: fee, providerShareCents: Math.max(0, (report.order.priceCents ?? 0) - fee), state: "SIMULATED" }, update: {} });
    return next;
  });
}

/**
 * 服务已签退、等主人验收时，报告草案必须存在：主人通过/不通过某项任务、宠托师撤销照片、后台重验等操作会改变快照，
 * 读取报告时按最新状态补生成新版本草案（保留旧版本；内容无变化时直接复用当前草案，不重复触发模型）。
 */
export async function ensureReportDraft(orderId: string, actorId: string, db: Db = defaultPrisma): Promise<void> {
  try {
    const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!order || !["SUBMITTED", "ACCEPTANCE_PENDING"].includes(order.status)) return;
    const accepted = await db.reportV13.count({ where: { orderId, status: "ACCEPTED" } });
    if (!accepted) await draftFulfillmentReport(orderId, actorId, db);
  } catch { /* 读取报告不因补生成失败而失败 */ }
}

export async function getLatestFulfillmentReport(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { ownerId: true, sitterId: true } });
  if (!order || order.ownerId !== actorId && order.sitterId !== actorId) throw new OrderError(order ? "FORBIDDEN" : "NOT_FOUND", "无权查看报告");
  await ensureReportDraft(orderId, actorId, db);
  const accepted = await db.reportV13.findFirst({ where: { orderId, status: "ACCEPTED" }, orderBy: { version: "desc" } });
  if (accepted) return accepted;
  const draft = await currentDraftReport(orderId, db);
  if (draft) return draft;
  // 没有任何有效草案（例如仅有已失效草案）时，返回最新版本但其状态仍为 DRAFT，读取侧可据 state 判断需重新生成。
  return db.reportV13.findFirst({ where: { orderId }, orderBy: { version: "desc" } });
}

/** Read the report and every record it references for an authorised order
 * participant. The page uses this projection so it never has to infer
 * verification or issue state from client-only data. */
export async function getFulfillmentReportDetails(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { ownerId: true, sitterId: true } });
  if (!order || order.ownerId !== actorId && order.sitterId !== actorId) throw new OrderError(order ? "FORBIDDEN" : "NOT_FOUND", "无权查看报告");
  await ensureReportDraft(orderId, actorId, db);
  const [acceptedReport, currentDraft, tasks, billing] = await Promise.all([
    db.reportV13.findFirst({ where: { orderId, status: "ACCEPTED" }, orderBy: { version: "desc" } }),
    currentDraftReport(orderId, db),
    db.reportV13.findFirst({ where: { orderId, status: "ACCEPTED" }, orderBy: { version: "desc" } }),
    db.taskV13.findMany({
      where: { orderId }, orderBy: { sequenceNo: "asc" },
      select: {
        id: true, title: true, code: true, status: true, fulfillmentState: true,
        evidences: { orderBy: { receivedAt: "asc" }, select: { id: true, evidenceRole: true, sourceState: true, sha256: true, duplicateFlag: true, receivedAt: true } },
        verifications: { orderBy: { version: "asc" }, select: { id: true, version: true, fulfillmentState: true, ruleFindings: true, reason: true, recommendedAction: true, createdAt: true } },
        issues: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, severity: true, status: true, reason: true, resolution: true, resubmissionCount: true, createdAt: true, updatedAt: true } },
      },
    }),
    db.billingEntryV13.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { id: true, feeType: true, grossAmountCents: true, platformFeeCents: true, state: true, createdAt: true } }),
  ]);
  // A summary workflow may create a newer draft after the owner has already
  // accepted a report. Keep the accepted result visible as the authoritative
  // read model so the page cannot ask for a second acceptance. Invalidated
  // drafts are never surfaced as the current report.
  return { report: acceptedReport ?? currentDraft, tasks, billing };
}

export async function getEvidenceForActor(evidenceId: string, actorId: string, db: Db = defaultPrisma) {
  const evidence = await db.evidenceV13.findUnique({ where: { id: evidenceId }, include: { order: true } });
  if (!evidence || (evidence.order.ownerId !== actorId && evidence.order.sitterId !== actorId && evidence.uploaderId !== actorId)) throw new OrderError(evidence ? "FORBIDDEN" : "NOT_FOUND", "无权查看证据");
  return evidence;
}

export async function getTaskVerification(taskId: string, actorId: string, db: Db = defaultPrisma) {
  const task = await db.taskV13.findUnique({ where: { id: taskId }, include: { order: true } });
  if (!task || task.order.ownerId !== actorId && task.order.sitterId !== actorId) throw new OrderError(task ? "FORBIDDEN" : "NOT_FOUND", "无权查看核验记录");
  return db.verificationV13.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
}

const ADMIN_KEY_RE = /^[A-Za-z0-9_:\-]{8,100}$/;

async function assertSupportAdmin(db: Prisma.TransactionClient, adminId: string) {
  const admin = await db.adminAccount.findUnique({ where: { id: adminId }, select: { status: true, role: true } });
  if (!admin || admin.status !== "ACTIVE" || !["SUPER", "SUPPORT"].includes(admin.role)) {
    throw new OrderError("FORBIDDEN", "当前后台账号没有该订单领域操作权限");
  }
}

/**
 * 后台领域动作：管理员补交任务材料（不冒用主人或宠托师账号）。
 * 原件字节与水印图写入私有存储，来源如实记为 SUPPLEMENTAL_UPLOAD，并双写订单事件与管理员审计。
 */
export async function supplementTaskEvidenceForAdmin(input: {
  orderId: string;
  taskId: string;
  adminId: string;
  buffer: Buffer;
  mimeType: string;
  evidenceRole: "BEFORE" | "AFTER" | "SINGLE";
  reason: string;
  requestKey: string;
}, db: Db = defaultPrisma) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new OrderError("INVALID_INPUT", "请填写 3～500 字的补交原因");
  if (!ADMIN_KEY_RE.test(input.requestKey)) throw new OrderError("INVALID_INPUT", "请求幂等编号无效");
  if (!/^(image\/(?:jpeg|png|webp))$/.test(input.mimeType) || input.buffer.byteLength === 0 || input.buffer.byteLength > 10 * 1024 * 1024) {
    throw new OrderError("CONFLICT", "仅支持不超过 10MB 的 JPEG、PNG 或 WebP 图片");
  }

  const scopedKey = `admin-supplement:${createHash("sha256").update(JSON.stringify([input.adminId, input.requestKey])).digest("hex")}`;
  const incomingHash = createHash("sha256").update(input.buffer).digest("hex");

  // Fast idempotency & preflight validation before touching disk.
  await assertSupportAdmin(db, input.adminId);
  const preTask = await db.taskV13.findFirst({ where: { id: input.taskId, orderId: input.orderId }, include: { order: { select: { status: true } } } });
  if (!preTask) throw new OrderError("NOT_FOUND", "该订单下不存在此任务");
  const priorCheck = await db.evidenceV13.findUnique({ where: { taskId_idempotencyKey: { taskId: preTask.id, idempotencyKey: scopedKey } } });
  if (priorCheck) {
    if (priorCheck.evidenceRole !== input.evidenceRole || priorCheck.sha256 !== incomingHash) {
      throw new OrderError("CONFLICT", "该请求编号已用于不同的补交材料");
    }
    return { evidence: priorCheck, replay: true };
  }
  if (!["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(preTask.order.status)) {
    throw new OrderError("CONFLICT", "当前订单状态不能补交履约材料");
  }
  if (await db.reportV13.count({ where: { orderId: input.orderId, status: "ACCEPTED" } })) {
    throw new OrderError("CONFLICT", "报告已验收，请通过售后补充材料，不改写原履约证据");
  }

  let files: Awaited<ReturnType<typeof evidenceFiles>>;
  try {
    files = await evidenceFiles({ buffer: input.buffer, taskId: preTask.id, orderId: input.orderId, role: input.evidenceRole });
  } catch {
    throw new OrderError("CONFLICT", "无法读取图片，请确认文件完整后重试");
  }

  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${preTask.id}`}))`;
      await assertSupportAdmin(tx, input.adminId);
      const task = await tx.taskV13.findFirst({ where: { id: input.taskId, orderId: input.orderId }, include: { order: { select: { status: true } } } });
      if (!task) throw new OrderError("NOT_FOUND", "该订单下不存在此任务");
      const prior = await tx.evidenceV13.findUnique({ where: { taskId_idempotencyKey: { taskId: task.id, idempotencyKey: scopedKey } } });
      if (prior) {
        if (prior.evidenceRole !== input.evidenceRole || prior.sha256 !== files.hash) {
          throw new OrderError("CONFLICT", "该请求编号已用于不同的补交材料");
        }
        return { evidence: prior, replay: true };
      }
      if (!["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(task.order.status)) {
        throw new OrderError("CONFLICT", "当前订单状态不能补交履约材料");
      }
      if (await tx.reportV13.count({ where: { orderId: input.orderId, status: "ACCEPTED" } })) {
        throw new OrderError("CONFLICT", "报告已验收，请通过售后补充材料，不改写原履约证据");
      }
      const evidence = await recordEvidenceInTx({
        orderId: task.orderId,
        visitId: task.visitId,
        taskId: task.id,
        uploaderId: input.adminId,
        idempotencyKey: scopedKey,
        sourceState: "SUPPLEMENTAL_UPLOAD",
        evidenceRole: input.evidenceRole,
        sha256: files.hash,
        originalObjectKey: files.originalObjectKey,
        previewObjectKey: files.previewObjectKey,
        byteLength: files.byteLength,
      }, tx);
      await appendOrderEvent({
        orderId: task.orderId,
        actorId: input.adminId,
        eventType: "EVIDENCE_SUBMITTED",
        payload: { taskId: task.id, evidenceId: evidence.id, role: input.evidenceRole, sha256: files.hash, actorType: "ADMIN", adminId: input.adminId, adminReason: reason },
        idempotencyKey: `evidence-event:${evidence.id}`,
      }, tx);
      await recordAdminAction({
        adminId: input.adminId,
        action: "ADMIN_EVIDENCE_SUPPLEMENTED",
        targetType: "TASK",
        targetId: task.id,
        detail: { orderId: task.orderId, evidenceId: evidence.id, role: input.evidenceRole, sha256: files.hash, reason },
      }, tx);
      return { evidence, replay: false };
    });
  } catch (error) {
    // Clean up freshly created disk files if the DB transaction rolled back.
    const root = storageRoot();
    await unlink(path.join(root, files.originalObjectKey)).catch(() => undefined);
    await unlink(path.join(root, files.previewObjectKey)).catch(() => undefined);
    throw error;
  }
}

/**
 * 后台领域动作：管理员撤回错图并留原因（保留原件与水印图字节，不删除数据库行）。
 */
export async function withdrawEvidenceForAdmin(input: {
  orderId: string;
  evidenceId: string;
  adminId: string;
  reason: string;
  requestKey: string;
}, db: Db = defaultPrisma) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new OrderError("INVALID_INPUT", "请填写 3～500 字的撤回原因");
  if (!ADMIN_KEY_RE.test(input.requestKey)) throw new OrderError("INVALID_INPUT", "请求幂等编号无效");

  const initial = await db.evidenceV13.findFirst({ where: { id: input.evidenceId, orderId: input.orderId }, select: { id: true, taskId: true, orderId: true } });
  if (!initial) throw new OrderError("NOT_FOUND", "该订单下不存在此证据材料");

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${initial.orderId} FOR UPDATE`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-evidence:${initial.taskId}`}))`;
    await assertSupportAdmin(tx, input.adminId);
    const evidence = await tx.evidenceV13.findFirst({
      where: { id: input.evidenceId, orderId: input.orderId },
      include: { task: true, order: { select: { status: true, ownerId: true } } },
    });
    if (!evidence) throw new OrderError("NOT_FOUND", "该订单下不存在此证据材料");
    if (evidence.withdrawnAt) {
      return {
        evidenceId: evidence.id,
        taskId: evidence.taskId,
        withdrawnAt: evidence.withdrawnAt,
        withdrawnById: evidence.withdrawnById,
        withdrawalReason: evidence.withdrawalReason,
        replay: true,
      };
    }
    if (!["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(evidence.order.status)) {
      throw new OrderError("CONFLICT", "订单已结束或尚未开始履约，不能撤回现场材料");
    }
    if (await tx.reportV13.count({ where: { orderId: evidence.orderId, status: "ACCEPTED" } })) {
      throw new OrderError("CONFLICT", "报告已验收，请通过售后处理，不改写原履约证据");
    }
    if (evidence.task.fulfillmentState === "HUMAN_CONFIRMED") {
      throw new OrderError("CONFLICT", "主人已确认本任务，请先沟通或通过售后处理");
    }
    const withdrawnAt = new Date();
    await tx.evidenceV13.update({
      where: { id: evidence.id },
      data: { withdrawnAt, withdrawnById: input.adminId, withdrawalReason: reason },
    });
    const previous = await tx.verificationV13.findFirst({ where: { taskId: evidence.taskId }, orderBy: { version: "desc" }, select: { version: true } });
    const active = await tx.evidenceV13.findMany({ where: { taskId: evidence.taskId, withdrawnAt: null }, select: { id: true } });
    const verification = await tx.verificationV13.create({
      data: {
        orderId: evidence.orderId,
        visitId: evidence.visitId,
        taskId: evidence.taskId,
        contractVersion: evidence.task.contractVersion,
        version: (previous?.version ?? 0) + 1,
        evidenceIds: active.map((item) => item.id),
        ruleFindings: ["EVIDENCE_WITHDRAWN", "ADMIN_ACTION"],
        fulfillmentState: "INSUFFICIENT",
        reason: `后台已撤回错图（${reason}），请补充有效材料并重新核验`,
        recommendedAction: "REQUEST_RESUBMISSION",
        traceId: trace(),
      },
    });
    await tx.taskV13.update({
      where: { id: evidence.taskId },
      data: evidence.order.status === "IN_PROGRESS"
        ? { status: "PENDING", submittedAt: null, fulfillmentState: "INSUFFICIENT" }
        : { fulfillmentState: "INSUFFICIENT" },
    });
    const openExisting = await tx.issueV13.count({ where: { taskId: evidence.taskId, status: { not: "RESOLVED" } } });
    if (!openExisting) {
      const issue = await tx.issueV13.create({
        data: {
          orderId: evidence.orderId,
          taskId: evidence.taskId,
          type: "MISSING_EVIDENCE",
          severity: "MEDIUM",
          status: evidence.order.status === "IN_PROGRESS" ? "WAITING_RESUBMISSION" : "HUMAN_REVIEW",
          reason: `后台已撤回错图：${reason}`,
          parentVerificationId: verification.id,
        },
      });
      await tx.notificationV13.create({
        data: {
          userId: evidence.order.ownerId,
          orderId: evidence.orderId,
          issueId: issue.id,
          type: "EVIDENCE_FIX_REQUIRED",
          priority: "NORMAL",
          message: `平台已撤回一项错误材料并记录原因：${reason}`,
          traceId: trace(),
        },
      });
    }
    await appendOrderEvent({
      orderId: evidence.orderId,
      actorId: input.adminId,
      eventType: "EVIDENCE_WITHDRAWN",
      payload: {
        taskId: evidence.taskId,
        evidenceId: evidence.id,
        role: evidence.evidenceRole,
        sha256: evidence.sha256,
        withdrawalReason: reason,
        withdrawnAt: withdrawnAt.toISOString(),
        withdrawnById: input.adminId,
        actorType: "ADMIN",
        adminId: input.adminId,
      },
      idempotencyKey: `evidence-withdrawn:${evidence.id}`,
    }, tx);
    await recordAdminAction({
      adminId: input.adminId,
      action: "ADMIN_EVIDENCE_WITHDRAWN",
      targetType: "EVIDENCE",
      targetId: evidence.id,
      detail: { orderId: evidence.orderId, taskId: evidence.taskId, sha256: evidence.sha256, reason, verificationId: verification.id },
    }, tx);
    return { evidenceId: evidence.id, taskId: evidence.taskId, withdrawnAt, withdrawnById: input.adminId, withdrawalReason: reason, replay: false };
  });
}

function canonicalJson(value: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])));
}

/**
 * 后台领域动作：基于当前真实订单材料生成新版本报告更正（不覆盖旧版，不代替主人验收）。
 */
export async function correctFulfillmentReportForAdmin(input: {
  orderId: string;
  adminId: string;
  expectedLatestVersion: number;
  summary: string;
  reason: string;
  requestKey: string;
}, db: Db = defaultPrisma) {
  const summary = input.summary.trim();
  const reason = input.reason.trim();
  if (summary.length < 3 || summary.length > 120) throw new OrderError("INVALID_INPUT", "报告更正摘要需为 3～120 字");
  if (reason.length < 3 || reason.length > 500) throw new OrderError("INVALID_INPUT", "请填写 3～500 字的报告更正原因");
  if (!Number.isInteger(input.expectedLatestVersion) || input.expectedLatestVersion < 0) throw new OrderError("INVALID_INPUT", "当前版本号参数无效");
  if (!ADMIN_KEY_RE.test(input.requestKey)) throw new OrderError("INVALID_INPUT", "请求幂等编号无效");

  const KIND = "ADMIN_REPORT_CORRECT";
  const jobKey = `${KIND}:${createHash("sha256").update(JSON.stringify([input.adminId, input.requestKey])).digest("hex")}`;
  const normalizedInput = { orderId: input.orderId, expectedLatestVersion: input.expectedLatestVersion, summary, reason, clientKey: input.requestKey };

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${jobKey}))`;
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${input.orderId} FOR UPDATE`;
    await assertSupportAdmin(tx, input.adminId);

    const priorJob = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
    if (priorJob) {
      if (priorJob.kind !== KIND || priorJob.createdByAdminId !== input.adminId || canonicalJson(jsonRecord(priorJob.input)) !== canonicalJson(normalizedInput)) {
        throw new OrderError("CONFLICT", "该请求编号已用于不同的报告更正内容");
      }
      const savedId = typeof jsonRecord(priorJob.result).reportId === "string" ? String(jsonRecord(priorJob.result).reportId) : null;
      if (savedId) {
        const existingReport = await tx.reportV13.findUniqueOrThrow({ where: { id: savedId } });
        return { report: existingReport, replay: true };
      }
    }

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      include: {
        visitsV13: { include: { tasks: { include: { evidences: { where: { withdrawnAt: null } }, issues: true, verifications: { orderBy: { version: "desc" }, take: 1 } } } } },
        contracts: { where: { approvalStatus: "ACTIVE" }, orderBy: { version: "desc" }, take: 1 },
      },
    });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (!["SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(order.status)) {
      throw new OrderError("CONFLICT", "当前订单尚未签退或已取消，不能生成报告更正版本");
    }
    const visit = order.visitsV13[0];
    if (!visit) throw new OrderError("CONFLICT", "上门任务尚未生成，不能更正报告");

    const latest = await tx.reportV13.findFirst({ where: { orderId: order.id }, orderBy: { version: "desc" }, select: { version: true } });
    const latestVersion = latest?.version ?? 0;
    if (latestVersion !== input.expectedLatestVersion) {
      throw new OrderError("CONFLICT", `报告最新版本已变为第 ${latestVersion} 版，请刷新后重试`);
    }

    const contractVersion = order.contracts[0]?.version ?? visit.tasks[0]?.contractVersion ?? 1;
    const items = visit.tasks.map((task) => {
      const verification = task.verifications[0];
      const unresolved = task.issues.some((issue) => issue.status !== "RESOLVED");
      const fulfillmentState = task.fulfillmentState === "HUMAN_CONFIRMED"
        ? "HUMAN_CONFIRMED"
        : unresolved && verification?.fulfillmentState === "EVIDENCE_SUPPORTED"
          ? "HUMAN_REVIEW"
          : verification?.fulfillmentState ?? task.fulfillmentState;
      return {
        taskId: task.id,
        evidenceIds: task.evidences.map((item) => item.id),
        verificationIds: verification ? [verification.id] : [],
        issueIds: task.issues.map((item) => item.id),
        fulfillmentState,
        ...(task.fulfillmentState === "HUMAN_CONFIRMED"
          ? { note: "AI 核验未完全通过，主人已确认这项服务（以主人判断为准）" }
          : unresolved
            ? { note: "存在未解决工单，需人工处理后再判断" }
            : verification?.reason
              ? { note: verification.reason }
              : {}),
      };
    });

    const snapshot = await validateFulfillmentReportSnapshot(
      order.id,
      { orderId: order.id, contractVersion, items, state: "DRAFT", generatedAt: new Date().toISOString(), summary, generationMode: "rule" },
      tx,
    );
    // Same-key admin correction replays keep the original report id, even if that draft was
    // later superseded; only an exact content match short-circuits before creating anything.
    const currentDraft = await currentDraftReport(order.id, tx);
    if (currentDraft && reportSnapshotSchema.safeParse(currentDraft.snapshot).success) {
      const parsed = reportSnapshotSchema.parse(currentDraft.snapshot);
      if (canonicalReportFacts(parsed.contractVersion, parsed.items) === canonicalReportFacts(contractVersion, snapshot.items) && canonicalJson({ summary }) === canonicalJson({ summary: parsed.summary })) {
        return { report: currentDraft, replay: true };
      }
    }
    const nextVersion = latestVersion + 1;
    // 每个创建草案出口（含后台更正）都统一旧稿失效；currentVersion 基于全部历史最大版本。
    await invalidateDraftReports(tx, order.id, "ADMIN_REPORT_CORRECTED", visit.tasks[0]?.id);
    const report = await tx.reportV13.create({
      data: {
        orderId: order.id,
        contractVersion,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        status: "DRAFT",
        version: nextVersion,
      },
    });
    await tx.dataMaintenanceJob.create({
      data: {
        kind: KIND,
        status: "SUCCEEDED",
        createdByAdminId: input.adminId,
        requestKey: jobKey,
        input: normalizedInput,
        preview: { previousVersion: latestVersion, nextVersion },
        result: { reportId: report.id, version: report.version },
      },
    });
    await appendOrderEvent({
      orderId: order.id,
      actorId: input.adminId,
      eventType: "REPORT_CORRECTED_BY_ADMIN",
      payload: { reportId: report.id, version: report.version, previousVersion: latestVersion, summary, reason, actorType: "ADMIN", adminId: input.adminId },
      idempotencyKey: `admin-report-correct:${report.id}`,
    }, tx);
    await recordAdminAction({
      adminId: input.adminId,
      action: "ADMIN_REPORT_VERSION_CORRECTED",
      targetType: "REPORT",
      targetId: report.id,
      detail: { orderId: order.id, previousVersion: latestVersion, version: report.version, summary, reason },
    }, tx);
    return { report, replay: false };
  });
}
