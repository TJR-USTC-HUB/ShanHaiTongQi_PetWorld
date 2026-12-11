import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { recordAdminAction } from "@/server/admin/audit";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";
import { initializePocket } from "@/server/pocket/service";
import { prepareUpload, writePrivate, privateFile, MAX_POCKET_BYTES, ffmpegPath } from "@/server/pocket/storage";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const CONTENT_CREATE_KEYS = [
  "conversations",
  "provider-applications",
  "postcards",
  "moments",
  "voices",
  "pocket-assets",
  "pocket-twins",
  "media",
] as const;

export type ContentCreateKey = (typeof CONTENT_CREATE_KEYS)[number];

const CREATE_KEY_SET = new Set<string>(CONTENT_CREATE_KEYS);

// Resources that may only be created through a real upload entry point.
const UPLOAD_ONLY_CREATE = new Set<string>(["media", "pocket-assets", "voices"]);

const UPLOAD_RESOURCES = new Set<string>(["media", "pocket-assets", "voices"]);

const UPDATE_KEYS = new Set<string>([
  "postcards",
  "moments",
  "voices",
  "pocket-assets",
  "pocket-twins",
  "media",
  "provider-applications",
]);

export interface ContentActor {
  id: string;
  role: "SUPER";
}

export interface CreateContentInput {
  data: Record<string, unknown>;
  reason: string;
  idempotencyKey: string;
}

export interface UpdateContentInput extends CreateContentInput {
  expectedRevision: number;
}

export interface UploadContentInput {
  file: File;
  data: Record<string, unknown>;
  reason: string;
  idempotencyKey: string;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function requiredString(data: Record<string, unknown>, key: string, label: string, max = 4000): string {
  const raw = data[key];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new V5ApiError("VALIDATION_ERROR", `${label}为必填字段`, 400);
  }
  if (raw.length > max) throw new V5ApiError("VALIDATION_ERROR", `${label}内容过长`, 400);
  return raw;
}

function optionalString(data: Record<string, unknown>, key: string, max = 4000): string | undefined {
  const raw = data[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new V5ApiError("VALIDATION_ERROR", `字段 ${key} 必须为字符串`, 400);
  if (raw.length > max) throw new V5ApiError("VALIDATION_ERROR", `字段 ${key} 内容过长`, 400);
  return raw;
}

function requiredId(data: Record<string, unknown>, key: string, label: string): string {
  const raw = data[key];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new V5ApiError("VALIDATION_ERROR", `${label}为必填字段`, 400);
  }
  return raw;
}

function requireReason(reason: string | undefined): string {
  if (!reason || reason.trim().length < 3) throw new V5ApiError("REASON_REQUIRED", "必须填写变更原因", 400);
  if (reason.length > 500) throw new V5ApiError("VALIDATION_ERROR", "变更原因过长", 400);
  return reason.trim();
}

function requireKey(idempotencyKey: string | undefined): string {
  if (!idempotencyKey || !/^[A-Za-z0-9_:\-]{8,128}$/.test(idempotencyKey)) {
    throw new V5ApiError("IDEMPOTENCY_REQUIRED", "必须提供有效的幂等键", 400);
  }
  return idempotencyKey;
}

async function requireAdminSuper(actor: ContentActor): Promise<string> {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  if (actor.role !== "SUPER") throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  const admin = await prisma.adminAccount.findUnique({ where: { id: actor.id }, select: { role: true, status: true } });
  if (!admin || admin.role !== "SUPER" || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return actor.id;
}

function canonicalFingerprint(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((item) => stableStringify(item)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

async function acquireLock(tx: Prisma.TransactionClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

function requestJobKey(kind: string, adminId: string, idempotencyKey: string): string {
  const digest = createHash("sha256").update(`${kind}:${adminId}:${idempotencyKey}`).digest("hex");
  return `${kind}:${digest}`;
}

interface StoredJobInput {
  canonicalHash?: string;
  result?: { id?: string; revision?: number; newId?: string };
  data?: Record<string, unknown>;
  resource?: string;
  targetId?: string;
  id?: string;
  expectedRevision?: number;
}

function replayFromJob<T extends { id: string }>(input: StoredJobInput, expectedKind: string, jobKind: string, adminId: string, boundAdminId: string, fingerprint: string): T | null {
  if (jobKind !== expectedKind) return null;
  if (boundAdminId !== adminId) return null;
  if (!input || input.canonicalHash !== fingerprint) return null;
  const result = input.result;
  if (!result || typeof result.id !== "string") return null;
  const shaped: Record<string, unknown> = { id: result.id };
  if (typeof result.revision === "number") shaped.revision = result.revision;
  if (typeof result.newId === "string") shaped.newId = result.newId;
  return shaped as unknown as T;
}

async function loadJob(requestKey: string) {
  return prisma.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
  });
}

function assertNoCrossAdminCollision(job: { createdByAdminId: string } | null, adminId: string): void {
  if (job && job.createdByAdminId !== adminId) {
    throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
  }
}

// ---------------- createManagedContent ----------------

export async function createManagedContent(
  actor: ContentActor,
  resource: string,
  input: CreateContentInput,
): Promise<{ id: string }> {
  const adminId = await requireAdminSuper(actor);
  if (!CREATE_KEY_SET.has(resource)) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持新建", 400);
  }
  if (UPLOAD_ONLY_CREATE.has(resource)) {
    throw new V5ApiError("UPLOAD_REQUIRED", "该资源需要通过上传入口新建真实文件", 400);
  }
  const reason = requireReason(input.reason);
  const idempotencyKey = requireKey(input.idempotencyKey);
  const data = input.data ?? {};

  switch (resource) {
    case "conversations":
      return createConversationAdmin(adminId, data, reason, idempotencyKey);
    case "provider-applications":
      return createProviderApplicationAdmin(adminId, data, reason, idempotencyKey);
    case "postcards":
      return createPostcardAdmin(adminId, data, reason, idempotencyKey);
    case "moments":
      return createMomentAdmin(adminId, data, reason, idempotencyKey);
    case "pocket-twins":
      return createTwinAdmin(adminId, data, reason, idempotencyKey);
    default:
      throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持新建", 400);
  }
}

const conversationService = new PrismaConversationDomainServices();

async function createConversationAdmin(
  adminId: string,
  data: Record<string, unknown>,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const ownerId = requiredId(data, "ownerId", "所属用户");
  const orderId = optionalString(data, "orderId", 128);
  const kind = "CONTENT_CREATE:conversations";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const canonical = canonicalFingerprint({ resource: "conversations", ownerId, orderId: orderId ?? null });

  await prisma.$transaction(async (tx) => {
    await acquireLock(tx, requestKey);
  });

  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
  if (!owner) throw new V5ApiError("FK_NOT_FOUND", "所属用户不存在", 400);
  if (orderId) {
    const order = await prisma.order.findFirst({ where: { id: orderId, ownerId }, select: { id: true } });
    if (!order) throw new V5ApiError("FK_NOT_FOUND", "订单不存在或不属于该用户", 400);
  }

  const existing = await loadJob(requestKey);
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing && !replay) {
    throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
  }
  if (replay) return { id: replay.id };

  let createdId: string;
  try {
    const state = await conversationService.createConversation(ownerId, orderId);
    createdId = state.conversationId;
  } catch {
    throw new V5ApiError("CONVERSATION_CREATE_FAILED", "会话创建失败", 502);
  }

  // The conversation was created outside the transaction above. Under a
  // concurrent same-key request another writer may win the job row; in that
  // case our freshly-created session is an orphan and must be released, and
  // we must return the winner's stored id (never the losing id).
  let winningId: string | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      await acquireLock(tx, requestKey);
      const confirmed = await tx.dataMaintenanceJob.findUnique({
        where: { requestKey },
        select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
      });
      if (confirmed) {
        const confirmedInput = (confirmed.input ?? {}) as StoredJobInput;
        const confirmedReplay = replayFromJob<{ id: string }>(confirmedInput, kind, confirmed.kind, adminId, confirmed.createdByAdminId, canonical);
        if (!confirmedReplay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
        winningId = confirmedReplay.id;
        return;
      }
      const created = await tx.agentSession.findUnique({ where: { id: createdId }, select: { id: true } });
      if (!created) throw new V5ApiError("NOT_FOUND", "会话未持久化", 502);
      await tx.dataMaintenanceJob.create({
        data: {
          kind,
          status: "DONE",
          createdByAdminId: adminId,
          requestKey,
          input: { resource: "conversations", canonicalHash: canonical, data: { ownerId, orderId: orderId ?? null }, result: { id: createdId } } as Prisma.InputJsonValue,
          preview: {},
          result: { id: createdId } as Prisma.InputJsonValue,
        },
      });
      await recordAdminAction(
        { adminId, action: "CONTENT_CREATE:conversations", targetType: "AgentSession", targetId: createdId, detail: { reason, requestKey, idempotencyKey } },
        tx,
      );
    });
  } catch (error) {
    // Only release our own losing session; never touch the winning id.
    if (winningId === null) {
      await prisma.agentSession.deleteMany({ where: { id: createdId } }).catch(() => undefined);
    }
    throw error;
  }

  if (winningId !== null) {
    // A concurrent same-key request already committed the canonical job before
    // our transaction observed it. Release the orphan we created (only ours;
    // the winning id is different because our session was freshly created).
    if (winningId !== createdId) {
      await prisma.agentSession.deleteMany({ where: { id: createdId } }).catch(() => undefined);
    }
    return { id: winningId };
  }

  return { id: createdId };
}

const APPLICATION_BIO_MAX = 2000;
const APPLICATION_PRICE_MAX = 400;

async function createProviderApplicationAdmin(
  adminId: string,
  data: Record<string, unknown>,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const applicantId = requiredId(data, "applicantId", "申请人");
  const bio = requiredString(data, "bio", "简介", APPLICATION_BIO_MAX);
  const priceText = requiredString(data, "priceText", "价格说明", APPLICATION_PRICE_MAX);
  const serviceTypes = readStringArray(data, "serviceTypes", "服务类型");
  const species = readStringArray(data, "species", "服务物种");
  const districts = readStringArray(data, "districts", "服务区域");
  const originLatitude = optionalNumber(data, "originLatitude", "出发点纬度");
  const originLongitude = optionalNumber(data, "originLongitude", "出发点经度");
  const serviceRadiusM = optionalInteger(data, "serviceRadiusM", "服务半径");
  if ((originLatitude === undefined) !== (originLongitude === undefined)) {
    throw new V5ApiError("VALIDATION_ERROR", "服务者出发点需同时提供经纬度", 400);
  }
  if (originLatitude !== undefined && (originLatitude < -90 || originLatitude > 90)) {
    throw new V5ApiError("VALIDATION_ERROR", "出发点纬度不合法", 400);
  }
  if (originLongitude !== undefined && (originLongitude < -180 || originLongitude > 180)) {
    throw new V5ApiError("VALIDATION_ERROR", "出发点经度不合法", 400);
  }
  if (serviceRadiusM !== undefined && (serviceRadiusM <= 0 || serviceRadiusM > 2_000_000_000)) {
    throw new V5ApiError("VALIDATION_ERROR", "服务半径不合法", 400);
  }

  const kind = "CONTENT_CREATE:provider-applications";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const canonical = canonicalFingerprint({
    resource: "provider-applications",
    applicantId,
    bio,
    priceText,
    serviceTypes,
    species,
    districts,
    originLatitude: originLatitude ?? null,
    originLongitude: originLongitude ?? null,
    serviceRadiusM: serviceRadiusM ?? null,
  });

  return prisma.$transaction(async (tx) => {
    await acquireLock(tx, requestKey);
    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true },
    });
    assertNoCrossAdminCollision(existing, adminId);
    const existingInput = (existing?.input ?? {}) as StoredJobInput;
    const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
    if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    if (replay) return { id: replay.id };

    const applicant = await tx.user.findUnique({ where: { id: applicantId }, select: { id: true } });
    if (!applicant) throw new V5ApiError("FK_NOT_FOUND", "申请人不存在", 400);

    const created = await tx.providerApplication.create({
      data: {
        applicantId,
        serviceTypes,
        species,
        districts,
        bio,
        priceText,
        status: "pending",
        originLatitude: originLatitude ?? null,
        originLongitude: originLongitude ?? null,
        serviceRadiusM: serviceRadiusM ?? null,
      },
      select: { id: true },
    });

    await tx.dataMaintenanceJob.create({
      data: {
        kind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: {
          resource: "provider-applications",
          canonicalHash: canonical,
          data: { applicantId, serviceTypes, species, districts, originLatitude: originLatitude ?? null, originLongitude: originLongitude ?? null, serviceRadiusM: serviceRadiusM ?? null },
          result: { id: created.id },
        } as Prisma.InputJsonValue,
        preview: {},
        result: { id: created.id } as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: "CONTENT_CREATE:provider-applications", targetType: "ProviderApplication", targetId: created.id, detail: { reason, requestKey, idempotencyKey } },
      tx,
    );
    return { id: created.id };
  });
}

function readStringArray(data: Record<string, unknown>, key: string, label: string): string[] {
  const raw = data[key];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new V5ApiError("VALIDATION_ERROR", `${label}必须为非空数组`, 400);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim().length === 0 || item.length > 120) {
      throw new V5ApiError("VALIDATION_ERROR", `${label}内容不合法`, 400);
    }
    out.push(item);
  }
  return out;
}

function optionalNumber(data: Record<string, unknown>, key: string, label: string): number | undefined {
  const raw = data[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw)) throw new V5ApiError("VALIDATION_ERROR", `${label}必须为数字`, 400);
  return raw;
}

function optionalInteger(data: Record<string, unknown>, key: string, label: string): number | undefined {
  const raw = data[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw)) throw new V5ApiError("VALIDATION_ERROR", `${label}必须为整数`, 400);
  return raw;
}

async function createPostcardAdmin(
  adminId: string,
  data: Record<string, unknown>,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const twinId = requiredId(data, "twinId", "口袋孪生");
  const title = requiredString(data, "title", "标题", 120);
  const storyText = requiredString(data, "storyText", "故事内容", 4000);
  const assetIds = Array.isArray(data.assetIds) ? (data.assetIds as unknown[]) : [];
  const assetIdList: string[] = [];
  for (const item of assetIds) {
    if (typeof item !== "string" || item.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "素材引用不合法", 400);
    assetIdList.push(item);
  }

  const kind = "CONTENT_CREATE:postcards";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const sourceRefId = `admin-manual:${requestKey}`;
  const canonical = canonicalFingerprint({ resource: "postcards", twinId, title, storyText, assetIds: assetIdList });

  return prisma.$transaction(async (tx) => {
    await acquireLock(tx, requestKey);
    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, createdByAdminId: true, input: true },
    });
    assertNoCrossAdminCollision(existing, adminId);
    const existingInput = (existing?.input ?? {}) as StoredJobInput;
    const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
    if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    if (replay) return { id: replay.id };

    const twin = await tx.petPocketTwin.findUnique({ where: { id: twinId }, select: { id: true, petId: true, pet: { select: { profileVersion: true, ownerId: true } } } });
    if (!twin) throw new V5ApiError("FK_NOT_FOUND", "口袋孪生不存在", 400);

    if (assetIdList.length > 0) {
      const assets = await tx.petPocketAsset.findMany({ where: { id: { in: assetIdList }, twinId: twin.id }, select: { id: true } });
      if (assets.length !== assetIdList.length) throw new V5ApiError("FK_NOT_FOUND", "部分素材不属于该口袋孪生", 400);
    }

    const conflict = await tx.petCarePostcard.findUnique({
      where: { twinId_sourceType_sourceRefId: { twinId: twin.id, sourceType: "ADMIN_MANUAL", sourceRefId } },
      select: { id: true },
    });
    if (conflict) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "明信片已被并发创建", 409);
    }

    const created = await tx.petCarePostcard.create({
      data: {
        twinId: twin.id,
        sourceType: "ADMIN_MANUAL",
        sourceRefId,
        title,
        storyText,
        assetIds: assetIdList,
        modelMode: "manual",
        modelProvider: null,
        profileVersion: twin.pet.profileVersion,
        status: "UNREAD",
      },
      select: { id: true },
    });

    await tx.dataMaintenanceJob.create({
      data: {
        kind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { resource: "postcards", canonicalHash: canonical, data: { twinId, title, storyText, assetIds: assetIdList }, result: { id: created.id } } as Prisma.InputJsonValue,
        preview: { sourceType: "ADMIN_MANUAL", sourceRefId },
        result: { id: created.id } as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: "CONTENT_CREATE:postcards", targetType: "PetCarePostcard", targetId: created.id, detail: { reason, requestKey, idempotencyKey, twinId: twin.id, sourceRefId } },
      tx,
    );
    return { id: created.id };
  });
}

async function createMomentAdmin(
  adminId: string,
  data: Record<string, unknown>,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const postcardId = requiredId(data, "postcardId", "所属明信片");
  const posterAssetId = requiredId(data, "posterAssetId", "贴纸主体素材");
  const title = requiredString(data, "title", "标题", 120);
  const code = optionalString(data, "code", 120);
  const motionAssetId = optionalString(data, "motionAssetId", 128);
  const exportAssetId = optionalString(data, "exportAssetId", 128);
  const sourceAssetIdsRaw = data.sourceAssetIds;
  const sourceAssetIds: string[] = [];
  if (sourceAssetIdsRaw !== undefined) {
    if (!Array.isArray(sourceAssetIdsRaw)) throw new V5ApiError("VALIDATION_ERROR", "来源素材引用不合法", 400);
    for (const item of sourceAssetIdsRaw) {
      if (typeof item !== "string" || item.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "来源素材引用不合法", 400);
      sourceAssetIds.push(item);
    }
  }

  const kind = "CONTENT_CREATE:moments";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const canonical = canonicalFingerprint({
    resource: "moments",
    postcardId,
    posterAssetId,
    title,
    code: code ?? null,
    motionAssetId: motionAssetId ?? null,
    exportAssetId: exportAssetId ?? null,
    sourceAssetIds,
  });

  return prisma.$transaction(async (tx) => {
    await acquireLock(tx, requestKey);
    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, createdByAdminId: true, input: true },
    });
    assertNoCrossAdminCollision(existing, adminId);
    const existingInput = (existing?.input ?? {}) as StoredJobInput;
    const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
    if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    if (replay) return { id: replay.id };

    const postcard = await tx.petCarePostcard.findUnique({ where: { id: postcardId }, select: { id: true, twinId: true, assetIds: true } });
    if (!postcard) throw new V5ApiError("FK_NOT_FOUND", "所属明信片不存在", 400);
    if (!postcard.assetIds.includes(posterAssetId)) {
      throw new V5ApiError("VALIDATION_ERROR", "贴纸主体素材必须来自同一明信片的实拍素材", 400);
    }
    const poster = await tx.petPocketAsset.findFirst({ where: { id: posterAssetId, twinId: postcard.twinId }, select: { id: true, kind: true } });
    if (!poster || !["IMAGE", "VIDEO", "STICKER"].includes(poster.kind)) {
      throw new V5ApiError("FK_NOT_FOUND", "贴纸主体素材必须为该孪生已有的图片或贴纸素材", 400);
    }
    if (motionAssetId) {
      const motion = await tx.petPocketAsset.findFirst({ where: { id: motionAssetId, twinId: postcard.twinId, kind: "VIDEO" }, select: { id: true } });
      if (!motion) throw new V5ApiError("FK_NOT_FOUND", "动态素材必须为该孪生的视频素材", 400);
    }
    if (exportAssetId) {
      const exportAsset = await tx.petPocketAsset.findFirst({ where: { id: exportAssetId, twinId: postcard.twinId, kind: "STICKER" }, select: { id: true } });
      if (!exportAsset) throw new V5ApiError("FK_NOT_FOUND", "导出素材必须为该孪生的贴纸素材", 400);
    }
    for (const id of sourceAssetIds) {
      const source = await tx.petPocketAsset.findFirst({ where: { id, twinId: postcard.twinId }, select: { id: true } });
      if (!source) throw new V5ApiError("FK_NOT_FOUND", "来源素材不属于该孪生", 400);
    }

    const created = await tx.petMomentSticker.create({
      data: {
        twinId: postcard.twinId,
        postcardId: postcard.id,
        title,
        code: code ?? `admin-${requestKey}`,
        posterAssetId,
        motionAssetId: motionAssetId ?? null,
        exportAssetId: exportAssetId ?? null,
        sourceAssetIds,
      },
      select: { id: true },
    });

    await tx.dataMaintenanceJob.create({
      data: {
        kind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { resource: "moments", canonicalHash: canonical, data: { postcardId, posterAssetId, title, code: code ?? null }, result: { id: created.id } } as Prisma.InputJsonValue,
        preview: {},
        result: { id: created.id } as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: "CONTENT_CREATE:moments", targetType: "PetMomentSticker", targetId: created.id, detail: { reason, requestKey, idempotencyKey, twinId: postcard.twinId } },
      tx,
    );
    return { id: created.id };
  });
}

async function createTwinAdmin(
  adminId: string,
  data: Record<string, unknown>,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const petId = requiredId(data, "petId", "宠物");
  const kind = "CONTENT_CREATE:pocket-twins";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const canonical = canonicalFingerprint({ resource: "pocket-twins", petId });

  const existing = await loadJob(requestKey);
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
  if (replay) return { id: replay.id };

  const pet = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true, ownerId: true } });
  if (!pet) throw new V5ApiError("FK_NOT_FOUND", "宠物不存在", 400);

  let twinId: string;
  try {
    const result = await initializePocket(pet.id, pet.ownerId, `admin-twin-init:${requestKey}`);
    if (!result || typeof result !== "object" || typeof (result as { twinId?: unknown }).twinId !== "string") {
      throw new V5ApiError("TWIN_INIT_FAILED", "口袋孪生初始化失败", 502);
    }
    twinId = (result as { twinId: string }).twinId;
  } catch (error) {
    if (error instanceof V5ApiError) throw error;
    throw new V5ApiError("TWIN_INIT_FAILED", "口袋孪生初始化失败", 502);
  }

  try {
    await prisma.$transaction(async (tx) => {
      await acquireLock(tx, requestKey);
      const confirmed = await tx.dataMaintenanceJob.findUnique({
        where: { requestKey },
        select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
      });
      if (confirmed) return;
      const twin = await tx.petPocketTwin.findUnique({ where: { id: twinId }, select: { id: true } });
      if (!twin) throw new V5ApiError("NOT_FOUND", "口袋孪生未持久化", 502);
      await tx.dataMaintenanceJob.create({
        data: {
          kind,
          status: "DONE",
          createdByAdminId: adminId,
          requestKey,
          input: { resource: "pocket-twins", canonicalHash: canonical, data: { petId }, result: { id: twinId } } as Prisma.InputJsonValue,
          preview: {},
          result: { id: twinId } as Prisma.InputJsonValue,
        },
      });
      await recordAdminAction(
        { adminId, action: "CONTENT_CREATE:pocket-twins", targetType: "PetPocketTwin", targetId: twinId, detail: { reason, requestKey, idempotencyKey, petId } },
        tx,
      );
    });
  } catch (error) {
    await prisma.petPocketTwin.deleteMany({ where: { id: twinId } }).catch(() => undefined);
    throw error;
  }
  return { id: twinId };
}

// ---------------- updateManagedContent ----------------

interface PostcardUpdateFields {
  title?: string;
  storyText?: string;
}
interface VoiceUpdateFields {
  label?: string;
  moodTag?: string;
}
interface TwinUpdateFields {
  appearancePrompt?: string | null;
  remindersMuted?: boolean;
}
interface ProviderApplicationUpdateFields {
  bio?: string;
  priceText?: string;
  serviceTypes?: string[];
  species?: string[];
  districts?: string[];
  originLatitude?: number | null;
  originLongitude?: number | null;
  serviceRadiusM?: number | null;
}

export async function updateManagedContent(
  actor: ContentActor,
  resource: string,
  id: string,
  input: UpdateContentInput,
): Promise<{ id: string; revision: number }> {
  const adminId = await requireAdminSuper(actor);
  if (!UPDATE_KEYS.has(resource)) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持更新", 400);
  }
  const reason = requireReason(input.reason);
  const idempotencyKey = requireKey(input.idempotencyKey);
  if (typeof input.expectedRevision !== "number" || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) {
    throw new V5ApiError("VALIDATION_ERROR", "expectedRevision 不合法", 400);
  }
  const data = input.data ?? {};
  if (Object.keys(data).length === 0) throw new V5ApiError("VALIDATION_ERROR", "没有可更新字段", 400);

  switch (resource) {
    case "postcards":
      return updatePostcardAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    case "moments":
      return updateMomentAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    case "voices":
      return updateVoiceAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    case "pocket-assets":
      return updatePocketAssetAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    case "pocket-twins":
      return updateTwinAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    case "media":
      return updateMediaAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    case "provider-applications":
      return updateProviderApplicationAdmin(adminId, id, data, input.expectedRevision, reason, idempotencyKey);
    default:
      throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持更新", 400);
  }
}

function rejectUnknownFields(data: Record<string, unknown>, allowed: Set<string>): void {
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) throw new V5ApiError("FIELD_FORBIDDEN", `字段 ${key} 不允许修改`, 400);
  }
}

interface StateRow {
  revision: number;
  archivedAt: Date | null;
  disabledAt: Date | null;
}

async function readState(tx: Prisma.TransactionClient, resource: string, recordId: string): Promise<StateRow> {
  const state = await tx.managedRecordState.findUnique({
    where: { resource_recordId: { resource, recordId } },
    select: { revision: true, archivedAt: true, disabledAt: true },
  });
  return { revision: state?.revision ?? 0, archivedAt: state?.archivedAt ?? null, disabledAt: state?.disabledAt ?? null };
}

function assertStateWritable(state: StateRow, expectedRevision: number): void {
  if (state.revision !== expectedRevision) {
    throw new V5ApiError("REVISION_CONFLICT", "记录已被修改，请刷新后重试", 409);
  }
  if (state.archivedAt) throw new V5ApiError("RECORD_ARCHIVED", "已归档记录不可修改", 409);
  if (state.disabledAt) throw new V5ApiError("RECORD_DISABLED", "已禁用记录不可修改", 409);
}

interface ResolvedUpdate {
  replay: { id: string; revision: number } | null;
}

// Records that a request may be consumed exactly once. An already-succeeded job
// for the same resource/requestKey is honored before any CAS check so that a
// network-level retry can never masquerade as a stale revision. A same-key
// different-payload request and a genuinely stale revision still fail.
async function resolveUpdateReplay(
  tx: Prisma.TransactionClient,
  adminId: string,
  kind: string,
  requestKey: string,
  canonical: string,
): Promise<ResolvedUpdate> {
  const existing = await tx.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, createdByAdminId: true, input: true },
  });
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string; revision: number }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing) {
    if (!replay || typeof replay.revision !== "number") {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    }
    return { replay: { id: replay.id, revision: replay.revision } };
  }
  return { replay: null };
}

async function resolveUpdateReplayUnlocked(
  adminId: string,
  kind: string,
  requestKey: string,
  canonical: string,
): Promise<ResolvedUpdate> {
  const existing = await loadJob(requestKey);
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string; revision: number }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing) {
    if (!replay || typeof replay.revision !== "number") {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    }
    return { replay: { id: replay.id, revision: replay.revision } };
  }
  return { replay: null };
}

async function writeState(
  tx: Prisma.TransactionClient,
  resource: string,
  recordId: string,
  adminId: string,
  reason: string,
  nextRevision: number,
): Promise<number> {
  const saved = await tx.managedRecordState.upsert({
    where: { resource_recordId: { resource, recordId } },
    create: { resource, recordId, reason, changedByAdminId: adminId, revision: nextRevision },
    update: { reason, changedByAdminId: adminId, revision: nextRevision },
    select: { revision: true },
  });
  return saved.revision;
}

interface JobOutcome {
  id: string;
  revision: number;
  backup?: Prisma.InputJsonValue;
}

async function runUpdateJob(
  tx: Prisma.TransactionClient,
  adminId: string,
  kind: string,
  requestKey: string,
  canonical: string,
  dataSnapshot: Record<string, unknown>,
  id: string,
  expectedRevision: number,
  mutate: () => Promise<{ revision: number; backup?: Prisma.InputJsonValue }>,
): Promise<JobOutcome> {
  const existing = await tx.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, createdByAdminId: true, input: true },
  });
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string; revision: number }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing) {
    if (!replay || typeof replay.revision !== "number") throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    return { id: replay.id, revision: replay.revision };
  }
  const outcome = await mutate();
  await tx.dataMaintenanceJob.create({
    data: {
      kind,
      status: "DONE",
      createdByAdminId: adminId,
      requestKey,
      input: { resource: dataSnapshot.resource, id, canonicalHash: canonical, expectedRevision, data: dataSnapshot, result: { id, revision: outcome.revision } } as Prisma.InputJsonValue,
      preview: {},
      ...(outcome.backup ? { backup: outcome.backup } : {}),
      result: { id, revision: outcome.revision } as Prisma.InputJsonValue,
    },
  });
  return { id, revision: outcome.revision, ...(outcome.backup ? { backup: outcome.backup } : {}) };
}

async function updatePostcardAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  rejectUnknownFields(data, new Set(["title", "storyText"]));
  const update: PostcardUpdateFields = {};
  const title = optionalString(data, "title", 120);
  const storyText = optionalString(data, "storyText", 4000);
  if (title === undefined && storyText === undefined) throw new V5ApiError("VALIDATION_ERROR", "没有可更新字段", 400);
  if (title !== undefined) {
    if (title.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "标题不能为空", 400);
    update.title = title;
  }
  if (storyText !== undefined) {
    if (storyText.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "故事内容不能为空", 400);
    update.storyText = storyText;
  }

  const kind = "CONTENT_UPDATE:postcards";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:postcards:${id}`;
  const canonical = canonicalFingerprint({ resource: "postcards", id, expectedRevision, data: update });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplay(tx, adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const postcard = await tx.petCarePostcard.findUnique({
      where: { id },
      select: { id: true, sourceType: true, sourceRefId: true, orderId: true, title: true, storyText: true, assetIds: true, modelMode: true, modelProvider: true, profileVersion: true, status: true, collectedAt: true, createdAt: true, twinId: true },
    });
    if (!postcard) throw new V5ApiError("NOT_FOUND", "明信片不存在", 404);
    const state = await readState(tx, "postcards", id);
    assertStateWritable(state, expectedRevision);

    // Source authenticity: order-backed and AI-generated postcards keep their origin untouched.
    const isOrderBacked = postcard.orderId !== null || postcard.sourceType === "SERVICE_ORDER";
    const isAiGenerated = postcard.modelMode !== "manual";
    const touchesStory = update.storyText !== undefined && update.storyText !== postcard.storyText;
    if ((isOrderBacked || isAiGenerated) && touchesStory) {
      throw new V5ApiError("SOURCE_IMMUTABLE", "已绑定订单或由模型生成的明信片不能改写原故事；请另建人工新版本", 409);
    }

    const nextTitle = update.title ?? postcard.title;
    const nextStory = update.storyText ?? postcard.storyText;
    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "postcards", title: update.title ?? null, storyText: update.storyText ?? null },
      id,
      expectedRevision,
      async () => {
        await tx.petCarePostcard.update({ where: { id }, data: { title: nextTitle, storyText: nextStory } });
        const revision = await writeState(tx, "postcards", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:postcards", targetType: "PetCarePostcard", targetId: id, detail: { reason, requestKey, idempotencyKey, changed: { ...update } } },
          tx,
        );
        return {
          revision,
          backup: {
            kind: "postcard-corrected",
            previous: { title: postcard.title, storyText: postcard.storyText, sourceType: postcard.sourceType, sourceRefId: postcard.sourceRefId, orderId: postcard.orderId, modelMode: postcard.modelMode, modelProvider: postcard.modelProvider, profileVersion: postcard.profileVersion, assetIds: postcard.assetIds, twinId: postcard.twinId },
            next: { title: nextTitle, storyText: nextStory },
          } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

async function updateMomentAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  rejectUnknownFields(data, new Set(["title"]));
  const title = optionalString(data, "title", 120);
  if (title === undefined || title.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "标题不能为空", 400);

  const kind = "CONTENT_UPDATE:moments";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:moments:${id}`;
  const canonical = canonicalFingerprint({ resource: "moments", id, expectedRevision, title });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplay(tx, adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const sticker = await tx.petMomentSticker.findUnique({
      where: { id },
      select: { id: true, title: true, isAccepted: true, posterAssetId: true, motionAssetId: true, exportAssetId: true, twinId: true, postcardId: true },
    });
    if (!sticker) throw new V5ApiError("NOT_FOUND", "贴纸不存在", 404);
    const state = await readState(tx, "moments", id);
    assertStateWritable(state, expectedRevision);

    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "moments", title },
      id,
      expectedRevision,
      async () => {
        await tx.petMomentSticker.update({ where: { id }, data: { title } });
        const revision = await writeState(tx, "moments", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:moments", targetType: "PetMomentSticker", targetId: id, detail: { reason, requestKey, idempotencyKey, changed: { title } } },
          tx,
        );
        return {
          revision,
          backup: { kind: "moment-label-corrected", previous: { title: sticker.title, posterAssetId: sticker.posterAssetId, motionAssetId: sticker.motionAssetId, exportAssetId: sticker.exportAssetId, twinId: sticker.twinId, postcardId: sticker.postcardId }, next: { title } } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

async function updateVoiceAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  rejectUnknownFields(data, new Set(["label", "moodTag"]));
  const update: VoiceUpdateFields = {};
  const label = optionalString(data, "label", 80);
  const moodTag = optionalString(data, "moodTag", 40);
  if (label === undefined && moodTag === undefined) throw new V5ApiError("VALIDATION_ERROR", "没有可更新字段", 400);
  if (label !== undefined) {
    if (label.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "标签不能为空", 400);
    update.label = label;
  }
  if (moodTag !== undefined) {
    if (moodTag.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "情绪标签不能为空", 400);
    update.moodTag = moodTag;
  }

  const kind = "CONTENT_UPDATE:voices";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:voices:${id}`;
  const canonical = canonicalFingerprint({ resource: "voices", id, expectedRevision, data: update });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplay(tx, adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const voice = await tx.petVoiceClip.findUnique({
      where: { id },
      select: { id: true, label: true, moodTag: true, assetId: true, sourceAssetId: true, isAccepted: true, deletedAt: true },
    });
    if (!voice) throw new V5ApiError("NOT_FOUND", "原声不存在", 404);
    if (voice.deletedAt) throw new V5ApiError("RECORD_ARCHIVED", "已删除的原声不可修改", 409);
    const state = await readState(tx, "voices", id);
    assertStateWritable(state, expectedRevision);

    const nextLabel = update.label ?? voice.label;
    const nextMood = update.moodTag ?? voice.moodTag;
    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "voices", label: update.label ?? null, moodTag: update.moodTag ?? null },
      id,
      expectedRevision,
      async () => {
        await tx.petVoiceClip.update({ where: { id }, data: { label: nextLabel, moodTag: nextMood } });
        const revision = await writeState(tx, "voices", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:voices", targetType: "PetVoiceClip", targetId: id, detail: { reason, requestKey, idempotencyKey, changed: { ...update } } },
          tx,
        );
        return {
          revision,
          backup: { kind: "voice-label-corrected", previous: { label: voice.label, moodTag: voice.moodTag, assetId: voice.assetId, sourceAssetId: voice.sourceAssetId, isAccepted: voice.isAccepted }, next: { label: nextLabel, moodTag: nextMood } } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

async function updatePocketAssetAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  rejectUnknownFields(data, new Set(["label"]));
  const label = optionalString(data, "label", 120);
  if (label === undefined || label.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "标签不能为空", 400);

  const kind = "CONTENT_UPDATE:pocket-assets";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:pocket-assets:${id}`;
  const canonical = canonicalFingerprint({ resource: "pocket-assets", id, expectedRevision, label });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplay(tx, adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const asset = await tx.petPocketAsset.findUnique({
      where: { id },
      select: { id: true, label: true, kind: true, storageKey: true, sha256: true, twinId: true },
    });
    if (!asset) throw new V5ApiError("NOT_FOUND", "口袋资产不存在", 404);
    const state = await readState(tx, "pocket-assets", id);
    assertStateWritable(state, expectedRevision);

    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "pocket-assets", label },
      id,
      expectedRevision,
      async () => {
        await tx.petPocketAsset.update({ where: { id }, data: { label } });
        const revision = await writeState(tx, "pocket-assets", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:pocket-assets", targetType: "PetPocketAsset", targetId: id, detail: { reason, requestKey, idempotencyKey, changed: { label } } },
          tx,
        );
        return {
          revision,
          backup: { kind: "asset-label-corrected", previous: { label: asset.label, kind: asset.kind, storageKey: asset.storageKey, twinId: asset.twinId }, next: { label } } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

async function updateTwinAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  rejectUnknownFields(data, new Set(["appearancePrompt", "remindersMuted"]));
  const update: TwinUpdateFields = {};
  if ("appearancePrompt" in data) {
    const raw = data.appearancePrompt;
    if (raw !== null) {
      if (typeof raw !== "string") throw new V5ApiError("VALIDATION_ERROR", "外观描述必须为字符串", 400);
      if (raw.length > 2000) throw new V5ApiError("VALIDATION_ERROR", "外观描述过长", 400);
      update.appearancePrompt = raw;
    } else {
      update.appearancePrompt = null;
    }
  }
  if ("remindersMuted" in data) {
    if (typeof data.remindersMuted !== "boolean") throw new V5ApiError("VALIDATION_ERROR", "提醒静音必须为布尔值", 400);
    update.remindersMuted = data.remindersMuted;
  }
  if (Object.keys(update).length === 0) throw new V5ApiError("VALIDATION_ERROR", "没有可更新字段", 400);

  const kind = "CONTENT_UPDATE:pocket-twins";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:pocket-twins:${id}`;
  const canonical = canonicalFingerprint({ resource: "pocket-twins", id, expectedRevision, data: update });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplay(tx, adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const twin = await tx.petPocketTwin.findUnique({
      where: { id },
      select: { id: true, petId: true, mode: true, appearancePrompt: true, remindersMuted: true, keepsakeEnabledAt: true, activeStickerId: true },
    });
    if (!twin) throw new V5ApiError("NOT_FOUND", "口袋孪生不存在", 404);
    const state = await readState(tx, "pocket-twins", id);
    assertStateWritable(state, expectedRevision);
    if (twin.mode === "KEEPSAKE") {
      throw new V5ApiError("OWNER_CONFIRMATION_REQUIRED", "纪念模式需主人本人二次确认，后台不可直接写入", 409);
    }

    const nextAppearance = update.appearancePrompt === undefined ? twin.appearancePrompt : update.appearancePrompt;
    const nextMuted = update.remindersMuted === undefined ? twin.remindersMuted : update.remindersMuted;
    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "pocket-twins", appearancePrompt: update.appearancePrompt ?? null, remindersMuted: update.remindersMuted ?? null },
      id,
      expectedRevision,
      async () => {
        await tx.petPocketTwin.update({ where: { id }, data: { appearancePrompt: nextAppearance, remindersMuted: nextMuted } });
        const revision = await writeState(tx, "pocket-twins", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:pocket-twins", targetType: "PetPocketTwin", targetId: id, detail: { reason, requestKey, idempotencyKey, changed: { ...update } } },
          tx,
        );
        return {
          revision,
          backup: { kind: "twin-corrected", previous: { appearancePrompt: twin.appearancePrompt, remindersMuted: twin.remindersMuted, mode: twin.mode, activeStickerId: twin.activeStickerId, petId: twin.petId }, next: { appearancePrompt: nextAppearance, remindersMuted: nextMuted } } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

async function updateMediaAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  rejectUnknownFields(data, new Set(["visibility"]));
  const visibility = data.visibility;
  if (visibility !== "PRIVATE" && visibility !== "PUBLIC") {
    throw new V5ApiError("VALIDATION_ERROR", "可见性必须为 PRIVATE 或 PUBLIC", 400);
  }

  const kind = "CONTENT_UPDATE:media";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:media:${id}`;
  const canonical = canonicalFingerprint({ resource: "media", id, expectedRevision, visibility });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplay(tx, adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const media = await tx.media.findUnique({
      where: { id },
      select: { id: true, ownerId: true, petId: true, storageKey: true, visibility: true, mimeType: true, sizeBytes: true },
    });
    if (!media) throw new V5ApiError("NOT_FOUND", "媒体不存在", 404);
    const state = await readState(tx, "media", id);
    assertStateWritable(state, expectedRevision);

    // Turning a private asset public requires an explicit owning resource;
    // otherwise the referenced material could leak outside its owner scope.
    if (visibility === "PUBLIC" && media.visibility === "PRIVATE") {
      const referenced = await tx.pet.count({ where: { avatarMediaId: media.id } });
      const postCount = await tx.post.count({ where: { mediaIds: { has: media.id } } });
      const evidenceCount = referenced + postCount;
      if (evidenceCount === 0) {
        throw new V5ApiError("VISIBILITY_UNREFERENCED", "私密素材没有合法引用，无法直接公开", 409);
      }
    }

    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "media", visibility },
      id,
      expectedRevision,
      async () => {
        await tx.media.update({ where: { id }, data: { visibility } });
        const revision = await writeState(tx, "media", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:media", targetType: "Media", targetId: id, detail: { reason, requestKey, idempotencyKey, previousVisibility: media.visibility, nextVisibility: visibility } },
          tx,
        );
        return {
          revision,
          backup: { kind: "media-visibility-corrected", previous: { visibility: media.visibility, ownerId: media.ownerId, petId: media.petId, storageKey: media.storageKey }, next: { visibility } } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

const APPLICATION_STATUS_UPDATABLE = new Set(["pending", "needs_more_info"]);

async function updateProviderApplicationAdmin(
  adminId: string,
  id: string,
  data: Record<string, unknown>,
  expectedRevision: number,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string; revision: number }> {
  const allowed = new Set(["bio", "priceText", "serviceTypes", "species", "districts", "originLatitude", "originLongitude", "serviceRadiusM"]);
  rejectUnknownFields(data, allowed);
  const update: ProviderApplicationUpdateFields = {};
  const bio = optionalString(data, "bio", APPLICATION_BIO_MAX);
  if (bio !== undefined) {
    if (bio.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "简介不能为空", 400);
    update.bio = bio;
  }
  const priceText = optionalString(data, "priceText", APPLICATION_PRICE_MAX);
  if (priceText !== undefined) {
    if (priceText.trim().length === 0) throw new V5ApiError("VALIDATION_ERROR", "价格说明不能为空", 400);
    update.priceText = priceText;
  }
  if ("serviceTypes" in data) update.serviceTypes = readStringArray(data, "serviceTypes", "服务类型");
  if ("species" in data) update.species = readStringArray(data, "species", "服务物种");
  if ("districts" in data) update.districts = readStringArray(data, "districts", "服务区域");
  if ("originLatitude" in data) {
    if (data.originLatitude === null) update.originLatitude = null;
    else {
      const value = optionalNumber(data, "originLatitude", "出发点纬度");
      if (value === undefined || value < -90 || value > 90) throw new V5ApiError("VALIDATION_ERROR", "出发点纬度不合法", 400);
      update.originLatitude = value;
    }
  }
  if ("originLongitude" in data) {
    if (data.originLongitude === null) update.originLongitude = null;
    else {
      const value = optionalNumber(data, "originLongitude", "出发点经度");
      if (value === undefined || value < -180 || value > 180) throw new V5ApiError("VALIDATION_ERROR", "出发点经度不合法", 400);
      update.originLongitude = value;
    }
  }
  if ("serviceRadiusM" in data) {
    if (data.serviceRadiusM === null) update.serviceRadiusM = null;
    else {
      const value = optionalInteger(data, "serviceRadiusM", "服务半径");
      if (value === undefined || value <= 0 || value > 2_000_000_000) throw new V5ApiError("VALIDATION_ERROR", "服务半径不合法", 400);
      update.serviceRadiusM = value;
    }
  }
  if (Object.keys(update).length === 0) throw new V5ApiError("VALIDATION_ERROR", "没有可更新字段", 400);

  const kind = "CONTENT_UPDATE:provider-applications";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const lockKey = `mutate:provider-applications:${id}`;
  const canonical = canonicalFingerprint({ resource: "provider-applications", id, expectedRevision, data: update });

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireLock(tx, lockKey);
    const early = await resolveUpdateReplayUnlocked(adminId, kind, requestKey, canonical);
    if (early.replay) return early.replay;
    const application = await tx.providerApplication.findUnique({
      where: { id },
      select: { id: true, applicantId: true, status: true, version: true, bio: true, priceText: true, serviceTypes: true, species: true, districts: true, originLatitude: true, originLongitude: true, serviceRadiusM: true, profileId: true },
    });
    if (!application) throw new V5ApiError("NOT_FOUND", "服务者申请不存在", 404);
    if (!APPLICATION_STATUS_UPDATABLE.has(application.status)) {
      throw new V5ApiError("APPLICATION_LOCKED", "只有待审核或需补充资料的申请可修改申请资料", 409);
    }
    const state = await readState(tx, "provider-applications", id);
    assertStateWritable(state, expectedRevision);

    const nextBio = update.bio ?? application.bio;
    const nextPrice = update.priceText ?? application.priceText;
    const nextServices = update.serviceTypes ?? application.serviceTypes;
    const nextSpecies = update.species ?? application.species;
    const nextDistricts = update.districts ?? application.districts;
    const nextLat = update.originLatitude === undefined ? application.originLatitude : update.originLatitude;
    const nextLng = update.originLongitude === undefined ? application.originLongitude : update.originLongitude;
    const nextRadius = update.serviceRadiusM === undefined ? application.serviceRadiusM : update.serviceRadiusM;
    return runUpdateJob(
      tx,
      adminId,
      kind,
      requestKey,
      canonical,
      { resource: "provider-applications", changed: { ...update } },
      id,
      expectedRevision,
      async () => {
        await tx.providerApplication.update({
          where: { id },
          data: {
            bio: nextBio,
            priceText: nextPrice,
            serviceTypes: nextServices,
            species: nextSpecies,
            districts: nextDistricts,
            originLatitude: nextLat,
            originLongitude: nextLng,
            serviceRadiusM: nextRadius,
            // Editing application material bumps its review version so domain
            // review flows see the change, while reviewed decisions stay fixed.
            version: application.version + 1,
          },
        });
        const revision = await writeState(tx, "provider-applications", id, adminId, reason, state.revision + 1);
        await recordAdminAction(
          { adminId, action: "CONTENT_UPDATE:provider-applications", targetType: "ProviderApplication", targetId: id, detail: { reason, requestKey, idempotencyKey, changed: { ...update }, previousVersion: application.version, nextVersion: application.version + 1 } },
          tx,
        );
        return {
          revision,
          backup: {
            kind: "application-material-corrected",
            previous: { bio: application.bio, priceText: application.priceText, serviceTypes: application.serviceTypes, species: application.species, districts: application.districts, originLatitude: application.originLatitude, originLongitude: application.originLongitude, serviceRadiusM: application.serviceRadiusM, version: application.version, status: application.status, applicantId: application.applicantId },
            next: { bio: nextBio, priceText: nextPrice, serviceTypes: nextServices, species: nextSpecies, districts: nextDistricts, originLatitude: nextLat, originLongitude: nextLng, serviceRadiusM: nextRadius, version: application.version + 1 },
          } as Prisma.InputJsonValue,
        };
      },
    );
  });
  return { id: outcome.id, revision: outcome.revision };
}

// ---------------- uploadManagedContent ----------------

const execute = promisify(execFile);

async function resolveUploadTarget(resource: "media" | "pocket-assets" | "voices", targetId: string): Promise<{ ownerUserId?: string; twinId?: string; postcardId?: string; twinPetId?: string }> {
  if (resource === "media") {
    const owner = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!owner) throw new V5ApiError("FK_NOT_FOUND", "媒体所有者不存在", 400);
    return { ownerUserId: owner.id };
  }
  if (resource === "pocket-assets") {
    const twin = await prisma.petPocketTwin.findUnique({ where: { id: targetId }, select: { id: true, petId: true } });
    if (!twin) throw new V5ApiError("FK_NOT_FOUND", "口袋孪生不存在", 400);
    return { twinId: twin.id, twinPetId: twin.petId };
  }
  const postcard = await prisma.petCarePostcard.findUnique({ where: { id: targetId }, select: { id: true, twinId: true } });
  if (!postcard) throw new V5ApiError("FK_NOT_FOUND", "明信片不存在", 400);
  return { postcardId: postcard.id, twinId: postcard.twinId };
}

async function detectAudioDuration(buffer: Buffer, mimeType: string): Promise<{ durationMs: number; mimeType: string }> {
  const allowed = new Set(["audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp4", "audio/aac"]);
  if (!allowed.has(mimeType)) {
    throw new V5ApiError("UNSUPPORTED_MEDIA", "仅支持 WAV / MP3 / M4A 音频", 400);
  }
  if (!buffer.length) throw new V5ApiError("VALIDATION_ERROR", "音频文件为空", 400);
  if (buffer.length > MAX_POCKET_BYTES) throw new V5ApiError("FILE_TOO_LARGE", "音频文件过大", 400);
  // Validate real bytes with ffprobe, never trusting client claims.
  const stored = await writePrivate(buffer, mimeType === "audio/x-wav" ? "audio/wav" : mimeType);
  try {
    const output = await execute(
      ffmpegPath(),
      ["-hide_banner", "-nostdin", "-i", privateFile(stored.storageKey), "-f", "null", "-"],
      { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true },
    ).catch((error: { stderr?: string; message?: string }) => {
      // ffprobe/ffmpeg exits non-zero for the probe pass; parse from stderr.
      return { stderr: error.stderr ?? "", stdout: "" };
    });
    const text = `${"stderr" in output ? output.stderr ?? "" : ""}`;
    const duration = text.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
    if (!duration) {
      throw new V5ApiError("MEDIA_UNREADABLE", "无法解析音频文件", 503);
    }
    const seconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new V5ApiError("MEDIA_UNREADABLE", "无法解析音频时长", 503);
    }
    return { durationMs: Math.round(seconds * 1000), mimeType: mimeType === "audio/x-wav" ? "audio/wav" : mimeType };
  } catch (error) {
    // Never leave orphaned bytes: remove the file we just wrote if the probe fails.
    const fs = await import("node:fs/promises");
    await fs.rm(privateFile(stored.storageKey), { force: true }).catch(() => undefined);
    if (error instanceof V5ApiError) throw error;
    throw new V5ApiError("MEDIA_PROCESSING_UNAVAILABLE", "音频处理暂不可用", 503);
  }
}

async function writeAudioPrivate(buffer: Buffer, mimeType: string) {
  const normalized = mimeType === "audio/x-wav" ? "audio/wav" : mimeType;
  return writePrivate(buffer, normalized);
}

export async function uploadManagedContent(
  actor: ContentActor,
  resource: "media" | "pocket-assets" | "voices",
  targetId: string,
  input: UploadContentInput,
): Promise<{ id: string }> {
  const adminId = await requireAdminSuper(actor);
  if (!UPLOAD_RESOURCES.has(resource)) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持上传", 400);
  }
  const reason = requireReason(input.reason);
  const idempotencyKey = requireKey(input.idempotencyKey);
  if (typeof targetId !== "string" || targetId.trim().length === 0) {
    throw new V5ApiError("VALIDATION_ERROR", "缺少目标引用", 400);
  }
  const file = input.file;
  if (!file || typeof file.arrayBuffer !== "function") {
    throw new V5ApiError("VALIDATION_ERROR", "缺少上传文件", 400);
  }

  const normalizedData = sanitizeUploadData(resource, input.data ?? {});
  let buffer: Buffer;
  try {
    buffer = Buffer.from(await file.arrayBuffer());
  } catch {
    throw new V5ApiError("FILE_READ_FAILED", "读取上传文件失败", 503);
  }
  if (!buffer.length) throw new V5ApiError("VALIDATION_ERROR", "上传文件为空", 400);
  if (buffer.length > MAX_POCKET_BYTES) throw new V5ApiError("FILE_TOO_LARGE", "文件超过大小限制", 400);
  const mimeType = file.type || "application/octet-stream";
  const target = await resolveUploadTarget(resource, targetId);

  switch (resource) {
    case "media":
      return uploadMediaAdmin(adminId, target.ownerUserId!, normalizedData, buffer, mimeType, file.name ?? "upload", reason, idempotencyKey);
    case "pocket-assets":
      return uploadPocketAssetAdmin(adminId, target.twinId!, normalizedData, buffer, mimeType, reason, idempotencyKey);
    case "voices":
      return uploadVoiceAdmin(adminId, target.postcardId!, target.twinId!, normalizedData, buffer, mimeType, reason, idempotencyKey);
    default:
      throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持上传", 400);
  }
}

const UPLOAD_FIELD_WHITELIST = new Map<string, Set<string>>([
  ["media", new Set(["petId", "visibility"])],
  ["pocket-assets", new Set(["label"])],
  ["voices", new Set(["label", "moodTag"])],
]);

function sanitizeUploadData(resource: string, data: Record<string, unknown>): Record<string, unknown> {
  // Uploads only honor a strict per-resource whitelist of user-controlled
  // descriptors. Anything else (storageKey/sha256/sizeBytes/ownerId/mimeType/
  // durationMs/isAccepted/...) is forged metadata and is rejected, never
  // silently dropped: a caller that sends it must fix its request.
  const allowed = UPLOAD_FIELD_WHITELIST.get(resource);
  if (!allowed) throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持上传", 400);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) throw new V5ApiError("FIELD_FORBIDDEN", `字段 ${key} 不允许上传`, 400);
  }
  const out: Record<string, unknown> = {};
  if (resource === "media") {
    if ("petId" in data) {
      const petId = data.petId;
      if (petId !== undefined && petId !== null) {
        if (typeof petId !== "string" || petId.trim().length === 0) {
          throw new V5ApiError("VALIDATION_ERROR", "宠物引用不合法", 400);
        }
        out.petId = petId;
      }
    }
    const visibility = data.visibility;
    if (visibility !== undefined && visibility !== null) {
      if (visibility !== "PUBLIC" && visibility !== "PRIVATE") {
        throw new V5ApiError("VALIDATION_ERROR", "可见性必须为 PRIVATE 或 PUBLIC", 400);
      }
      out.visibility = visibility;
    }
    return out;
  }
  const label = optionalString(data, "label", 120);
  if (label !== undefined && label.trim().length > 0) out.label = label;
  if (resource === "voices") {
    const moodTag = optionalString(data, "moodTag", 40);
    if (moodTag !== undefined && moodTag.trim().length > 0) out.moodTag = moodTag;
  }
  return out;
}

async function uploadMediaAdmin(
  adminId: string,
  ownerUserId: string,
  data: Record<string, unknown>,
  buffer: Buffer,
  mimeType: string,
  originalName: string,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const petIdInput = typeof data.petId === "string" ? data.petId : undefined;
  const visibility = data.visibility === "PUBLIC" ? "PUBLIC" : "PRIVATE";
  if (petIdInput) {
    const pet = await prisma.pet.findFirst({ where: { id: petIdInput, ownerId: ownerUserId }, select: { id: true } });
    if (!pet) throw new V5ApiError("FK_NOT_FOUND", "宠物不存在或不属于该用户", 400);
  }

  const kind = "CONTENT_UPLOAD:media";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const canonical = canonicalFingerprint({ resource: "media", ownerUserId, petId: petIdInput ?? null, sha256, mimeType, byteLength: buffer.byteLength, visibility });

  const existing = await prisma.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, status: true, createdByAdminId: true, input: true },
  });
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
  if (replay) return { id: replay.id };

  if (!["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm"].includes(mimeType)) {
    throw new V5ApiError("UNSUPPORTED_MEDIA", "仅支持 JPG、PNG、WebP 照片或 MP4、MOV、WebM 视频", 400);
  }

  let prepared: Awaited<ReturnType<typeof prepareUpload>>;
  try {
    prepared = await prepareUpload(buffer, mimeType);
  } catch (error) {
    if (error instanceof V5ApiError) throw error;
    throw new V5ApiError("MEDIA_PROCESSING_UNAVAILABLE", "媒体处理暂不可用", 503);
  }

  const storedKeys: string[] = [];
  try {
    const { storageKey, previewKey } = extractStorageKeys(prepared);
    storedKeys.push(storageKey);
    if (previewKey) storedKeys.push(previewKey);

    const created = await prisma.$transaction(async (tx) => {
      await acquireLock(tx, requestKey);
      const confirmed = await tx.dataMaintenanceJob.findUnique({
        where: { requestKey },
        select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
      });
      if (confirmed) {
        const replayInput = (confirmed.input ?? {}) as StoredJobInput;
        const replayJob = replayFromJob<{ id: string }>(replayInput, kind, confirmed.kind, adminId, confirmed.createdByAdminId, canonical);
        if (!replayJob) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
        return { id: replayJob.id, wrote: false };
      }
      const media = await tx.media.create({
        data: {
          ownerId: ownerUserId,
          petId: petIdInput ?? null,
          storageKey,
          mimeType: prepared.mimeType,
          sizeBytes: prepared.byteLength,
          visibility,
          exifSanitized: true,
        },
        select: { id: true },
      });
      await tx.dataMaintenanceJob.create({
        data: {
          kind,
          status: "DONE",
          createdByAdminId: adminId,
          requestKey,
          input: { resource: "media", canonicalHash: canonical, targetId: ownerUserId, data: { ownerUserId, petId: petIdInput ?? null, visibility, sha256, mimeType: prepared.mimeType, byteLength: prepared.byteLength, originalName }, result: { id: media.id } } as Prisma.InputJsonValue,
          preview: { sha256 },
          result: { id: media.id } as Prisma.InputJsonValue,
        },
      });
      await recordAdminAction(
        { adminId, action: "CONTENT_UPLOAD:media", targetType: "Media", targetId: media.id, detail: { reason, requestKey, idempotencyKey, ownerUserId, sha256, sizeBytes: prepared.byteLength } },
        tx,
      );
      return { id: media.id, wrote: true };
    });
    if (!created.wrote) {
      // No new row was created: clean up duplicate bytes ourselves.
      await cleanupFiles(storedKeys);
    }
    return { id: created.id };
  } catch (error) {
    await cleanupFiles(storedKeys);
    throw error;
  }
}

function extractStorageKeys(prepared: { storageKey: string; metadata?: unknown }): { storageKey: string; previewKey?: string } {
  const metadata = record(prepared.metadata);
  const previewKey = typeof metadata.previewStorageKey === "string" ? metadata.previewStorageKey : undefined;
  return { storageKey: prepared.storageKey, ...(previewKey ? { previewKey } : {}) };
}

async function cleanupFiles(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const fs = await import("node:fs/promises");
  for (const key of keys) {
    await fs.rm(privateFile(key), { force: true }).catch(() => undefined);
  }
}

async function uploadPocketAssetAdmin(
  adminId: string,
  twinId: string,
  data: Record<string, unknown>,
  buffer: Buffer,
  mimeType: string,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const kind = "CONTENT_UPLOAD:pocket-assets";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const label = typeof data.label === "string" && data.label.trim().length > 0 ? data.label : "后台补充素材";
  const canonical = canonicalFingerprint({ resource: "pocket-assets", twinId, sha256, mimeType, byteLength: buffer.byteLength, label });

  const existing = await prisma.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, status: true, createdByAdminId: true, input: true },
  });
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
  if (replay) return { id: replay.id };

  if (!["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm"].includes(mimeType)) {
    throw new V5ApiError("UNSUPPORTED_MEDIA", "仅支持 JPG、PNG、WebP 照片或 MP4、MOV、WebM 视频", 400);
  }
  const assetCount = await prisma.petPocketAsset.count({ where: { twinId } });
  if (assetCount >= 200) throw new V5ApiError("ASSET_LIMIT", "当前口袋空间素材已满", 409);

  let prepared: Awaited<ReturnType<typeof prepareUpload>>;
  try {
    prepared = await prepareUpload(buffer, mimeType);
  } catch (error) {
    if (error instanceof V5ApiError) throw error;
    throw new V5ApiError("MEDIA_PROCESSING_UNAVAILABLE", "媒体处理暂不可用", 503);
  }

  const { storageKey, previewKey } = extractStorageKeys(prepared);
  const storedKeys = [storageKey, ...(previewKey ? [previewKey] : [])];
  try {
    const created = await prisma.$transaction(async (tx) => {
      await acquireLock(tx, requestKey);
      const confirmed = await tx.dataMaintenanceJob.findUnique({
        where: { requestKey },
        select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
      });
      if (confirmed) {
        const replayInput = (confirmed.input ?? {}) as StoredJobInput;
        const replayJob = replayFromJob<{ id: string }>(replayInput, kind, confirmed.kind, adminId, confirmed.createdByAdminId, canonical);
        if (!replayJob) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
        return { id: replayJob.id, wrote: false };
      }
      const twin = await tx.petPocketTwin.findUnique({ where: { id: twinId }, select: { id: true } });
      if (!twin) throw new V5ApiError("FK_NOT_FOUND", "口袋孪生不存在", 400);
      const metadata = record(prepared.metadata);
      const asset = await tx.petPocketAsset.create({
        data: {
          twinId: twin.id,
          kind: prepared.kind,
          label,
          storageKey,
          mimeType: prepared.mimeType,
          byteLength: prepared.byteLength,
          sha256,
          durationMs: prepared.durationMs ?? null,
          sourceType: "ADMIN_MANUAL",
          metadata: { ...metadata } as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      await tx.dataMaintenanceJob.create({
        data: {
          kind,
          status: "DONE",
          createdByAdminId: adminId,
          requestKey,
          input: { resource: "pocket-assets", canonicalHash: canonical, targetId: twinId, data: { twinId, label, sha256, mimeType: prepared.mimeType, byteLength: prepared.byteLength }, result: { id: asset.id } } as Prisma.InputJsonValue,
          preview: { sha256 },
          result: { id: asset.id } as Prisma.InputJsonValue,
        },
      });
      await recordAdminAction(
        { adminId, action: "CONTENT_UPLOAD:pocket-assets", targetType: "PetPocketAsset", targetId: asset.id, detail: { reason, requestKey, idempotencyKey, twinId, sha256, sizeBytes: prepared.byteLength } },
        tx,
      );
      return { id: asset.id, wrote: true };
    });
    if (!created.wrote) await cleanupFiles(storedKeys);
    return { id: created.id };
  } catch (error) {
    await cleanupFiles(storedKeys);
    throw error;
  }
}

async function uploadVoiceAdmin(
  adminId: string,
  postcardId: string,
  twinId: string,
  data: Record<string, unknown>,
  buffer: Buffer,
  mimeType: string,
  reason: string,
  idempotencyKey: string,
): Promise<{ id: string }> {
  const kind = "CONTENT_UPLOAD:voices";
  const requestKey = requestJobKey(kind, adminId, idempotencyKey);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const label = typeof data.label === "string" && data.label.trim().length > 0 ? data.label : "后台补充原声";
  const moodTag = typeof data.moodTag === "string" && data.moodTag.trim().length > 0 ? data.moodTag : "general";
  const canonical = canonicalFingerprint({ resource: "voices", postcardId, twinId, sha256, mimeType, byteLength: buffer.byteLength, label, moodTag });

  const existing = await prisma.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, status: true, createdByAdminId: true, input: true },
  });
  assertNoCrossAdminCollision(existing, adminId);
  const existingInput = (existing?.input ?? {}) as StoredJobInput;
  const replay = existing ? replayFromJob<{ id: string }>(existingInput, kind, existing.kind, adminId, existing.createdByAdminId, canonical) : null;
  if (existing && !replay) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
  if (replay) return { id: replay.id };

  const postcard = await prisma.petCarePostcard.findUnique({ where: { id: postcardId }, select: { id: true, twinId: true, assetIds: true } });
  if (!postcard) throw new V5ApiError("FK_NOT_FOUND", "明信片不存在", 400);
  if (postcard.twinId !== twinId) throw new V5ApiError("FK_NOT_FOUND", "原声与明信片归属不一致", 400);

  const probe = await detectAudioDuration(buffer, mimeType);
  let storedAudio: { storageKey: string; sha256: string; byteLength: number; mimeType: string } | null = null;
  try {
    storedAudio = await writeAudioPrivate(buffer, probe.mimeType);
    const audioKey = storedAudio.storageKey;
    const created = await prisma.$transaction(async (tx) => {
      await acquireLock(tx, requestKey);
      const confirmed = await tx.dataMaintenanceJob.findUnique({
        where: { requestKey },
        select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
      });
      if (confirmed) {
        const replayInput = (confirmed.input ?? {}) as StoredJobInput;
        const replayJob = replayFromJob<{ id: string }>(replayInput, kind, confirmed.kind, adminId, confirmed.createdByAdminId, canonical);
        if (!replayJob) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
        return { id: replayJob.id, wrote: false };
      }
      const card = await tx.petCarePostcard.findUnique({ where: { id: postcardId }, select: { id: true, twinId: true, assetIds: true } });
      if (!card || card.twinId !== twinId) throw new V5ApiError("FK_NOT_FOUND", "明信片或归属已变化", 409);
      const asset = await tx.petPocketAsset.create({
        data: {
          twinId,
          kind: "AUDIO",
          label,
          storageKey: audioKey,
          mimeType: storedAudio!.mimeType,
          byteLength: storedAudio!.byteLength,
          sha256: storedAudio!.sha256,
          durationMs: probe.durationMs,
          sourceType: "ADMIN_MANUAL",
          sourceRefId: postcardId,
          metadata: { adminUpload: true, moodTag } as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      const clip = await tx.petVoiceClip.create({
        data: {
          twinId,
          postcardId,
          label,
          moodTag,
          assetId: asset.id,
          sourceAssetId: asset.id,
          durationMs: probe.durationMs,
          startMs: 0,
          isAccepted: false,
        },
        select: { id: true },
      });
      await tx.dataMaintenanceJob.create({
        data: {
          kind,
          status: "DONE",
          createdByAdminId: adminId,
          requestKey,
          input: { resource: "voices", canonicalHash: canonical, targetId: postcardId, data: { postcardId, twinId, label, moodTag, sha256, mimeType: storedAudio!.mimeType, byteLength: storedAudio!.byteLength, durationMs: probe.durationMs }, result: { id: clip.id } } as Prisma.InputJsonValue,
          preview: { sha256, durationMs: probe.durationMs },
          result: { id: clip.id } as Prisma.InputJsonValue,
        },
      });
      await recordAdminAction(
        { adminId, action: "CONTENT_UPLOAD:voices", targetType: "PetVoiceClip", targetId: clip.id, detail: { reason, requestKey, idempotencyKey, postcardId, sha256, durationMs: probe.durationMs } },
        tx,
      );
      return { id: clip.id, wrote: true };
    });
    if (!created.wrote) await cleanupFiles([storedAudio.storageKey]);
    return { id: created.id };
  } catch (error) {
    if (storedAudio) await cleanupFiles([storedAudio.storageKey]);
    throw error;
  }
}
