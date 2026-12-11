import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Prisma, type Pet, type PetPocketAsset, type PetPocketJob } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db";
import { assertOwner, V5ApiError } from "@/lib/auth/guard";
import { runIdempotent } from "@/server/idempotency";
import {
  assertRuntimeAvailable,
  filterActiveIds,
  isRecordActive,
  type RuntimeResource,
} from "@/server/admin/managed-state";
import { aiCapabilities, companionReply, generatePostcard, inspectAppearance } from "./ai";
import { captureSchema, chatSchema, collectSchema, generationSchema, letterSchema, modeSchema, sourceCounts, voiceEditSchema } from "./contracts";
import { extractVoice, photoSticker, prepareUpload, privateFile, videoGif, videoPoster, writePrivate } from "./storage";
import { generatePetPortrait, mediaCapabilities, readPetMotion, submitPetMotion } from "./media";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const activeOrders = ["PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"] as const;
const assetUrl = (petId: string, id: string) => `/api/pets/${encodeURIComponent(petId)}/pocket/assets/${encodeURIComponent(id)}`;
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Map a ManagedStateError thrown by shared gates onto the pocket API error surface. */
function stateDenied(error: unknown, fallbackCode: string): never {
  if (error && typeof error === "object" && (error as { name?: string }).name === "ManagedStateError") {
    throw new V5ApiError(fallbackCode, "这份内容已被管理员归档或禁用，暂不可用", 409);
  }
  throw error;
}

/** Assert a record on a gated resource is neither archived nor disabled. */
async function assertActive(resource: RuntimeResource, recordId: string, code: string): Promise<void> {
  try {
    await assertRuntimeAvailable(resource, recordId);
  } catch (error) {
    stateDenied(error, code);
  }
}

async function cachedMutation<T>(userId: string, key: string, route: string, body: unknown): Promise<{ hit: true; value: T } | { hit: false }> {
  const cached = await prisma.idempotencyRecord.findUnique({ where: { userId_key: { userId, key } } });
  if (!cached || cached.expiresAt <= new Date()) return { hit: false };
  const hash = createHash("sha256").update(route + JSON.stringify(body)).digest("hex");
  if (cached.requestHash !== hash) throw new V5ApiError("IDEMPOTENCY_KEY_REUSED", "该提交标识已用于其他内容，请重新提交", 409);
  return { hit: true, value: cached.responseBody as T };
}
export function requireRequestKey(request: Request) {
  const key = request.headers.get("idempotency-key");
  if (!key || !/^[a-zA-Z0-9_:\-]{8,100}$/.test(key)) throw new V5ApiError("IDEMPOTENCY_KEY_REQUIRED", "请刷新页面后重试提交", 400);
  return key;
}

export async function getTwin(petId: string, userId: string) {
  const pet = await assertOwner(petId, userId);
  const twin = await prisma.petPocketTwin.findUnique({ where: { petId } });
  if (!twin) throw new V5ApiError("POCKET_NOT_INITIALIZED", "请先开启这只宠物的口袋空间", 409);
  // Runtime gate: an admin-archived/disabled twin stays readable via pocketState
  // but must reject any mutation entry point that requires a live twin.
  await assertActive("pocket-twins", twin.id, "POCKET_ARCHIVED");
  return { pet, twin };
}

function publicAsset(petId: string, asset: PetPocketAsset) {
  const metadata = record(asset.metadata);
  return {
    id: asset.id, kind: asset.kind, label: asset.label, url: assetUrl(petId, asset.id),
    mimeType: typeof metadata.previewMimeType === "string" ? metadata.previewMimeType : asset.mimeType,
    durationMs: asset.durationMs, sourceType: asset.sourceType, sourceRefId: asset.sourceRefId,
    sourceOrderId: asset.sourceOrderId, sourceAssetId: asset.sourceAssetId, sourceEvidenceIds: asset.sourceEvidenceIds,
    createdAt: asset.createdAt, sha256: asset.sha256,
    renderStyle: metadata.renderStyle || null, emotion: metadata.emotion || null, stageAssetId: metadata.stageAssetId || null,
    observedTraits: metadata.observedTraits || [], appearanceMode: metadata.appearanceMode || null,
  };
}

export async function pocketState(petId: string, userId: string) {
  const pet = await assertOwner(petId, userId);
  const twinRow = await prisma.petPocketTwin.findUnique({ where: { petId }, include: {
    assets: { orderBy: { createdAt: "desc" }, take: 200 },
    postcards: { orderBy: { createdAt: "desc" }, take: 50 },
    stickers: { where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 100 },
    voices: { where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 100 },
    letters: { orderBy: { createdAt: "desc" }, take: 50 },
    messages: { orderBy: { createdAt: "desc" }, take: 30 },
    jobs: { orderBy: { createdAt: "desc" }, take: 20 },
  } });
  if (twinRow) await assertActive("pocket-twins", twinRow.id, "POCKET_ARCHIVED");
  // Batch-filter archived/disabled child objects before counting or returning.
  let twin = twinRow;
  if (twin) {
    const [assetsActive, postcardsActive, stickersActive, voicesActive] = await Promise.all([
      filterActiveIds("pocket-assets", twin.assets.map((a) => a.id)),
      filterActiveIds("postcards", twin.postcards.map((p) => p.id)),
      filterActiveIds("moments", twin.stickers.map((s) => s.id)),
      filterActiveIds("voices", twin.voices.map((v) => v.id)),
    ]);
    const assetSet = new Set(assetsActive.activeIds);
    const postcardSet = new Set(postcardsActive.activeIds);
    const stickerSet = new Set(stickersActive.activeIds);
    const voiceSet = new Set(voicesActive.activeIds);
    twin = {
      ...twin,
      assets: twin.assets.filter((a) => assetSet.has(a.id)),
      postcards: twin.postcards.filter((p) => postcardSet.has(p.id)).map((p) => ({ ...p, assetIds: p.assetIds.filter((id) => assetSet.has(id)) })),
      stickers: twin.stickers.filter((s) => stickerSet.has(s.id) && assetSet.has(s.posterAssetId)).map((s) => ({ ...s, motionAssetId: s.motionAssetId && assetSet.has(s.motionAssetId) ? s.motionAssetId : null, exportAssetId: s.exportAssetId && assetSet.has(s.exportAssetId) ? s.exportAssetId : null })),
      voices: twin.voices.filter((v) => voiceSet.has(v.id) && assetSet.has(v.assetId)),
    };
    // Suppress activeStickerId when the underlying sticker is no longer active.
    if (twin.activeStickerId && !twin.stickers.map((s) => s.id).includes(twin.activeStickerId)) {
      twin = { ...twin, activeStickerId: null };
    }
  }
  const rawOrders = await prisma.order.findMany({
    where: { ownerId: userId, status: { in: ["COMPLETED", "ARCHIVED"] }, OR: [{ petId }, { tasksV13: { some: { subjectKey: petId } } }] },
    orderBy: { updatedAt: "desc" }, take: 40,
    select: { id: true, updatedAt: true, status: true, _count: { select: { evidencesV13: true } } },
  });
  const activeOrderIds = new Set((await filterActiveIds("orders", rawOrders.map((order) => order.id))).activeIds);
  const orders = rawOrders.filter((order) => activeOrderIds.has(order.id));
  // A stale stageAssetId would point a returned sticker card at an archived asset; drop it.
  const activeAssetIds = new Set((twin?.assets || []).map((a) => a.id));
  const assetsOut = (twin?.assets || []).map((asset) => {
    const projected = publicAsset(petId, asset);
    if (projected.stageAssetId && (typeof projected.stageAssetId !== "string" || !activeAssetIds.has(projected.stageAssetId))) {
      return { ...projected, stageAssetId: null };
    }
    return projected;
  });
  return {
    pet: { id: pet.id, name: pet.name, species: pet.species, profileVersion: pet.profileVersion, avatarUrl: pet.avatarMediaId ? `/api/media/${pet.avatarMediaId}` : null },
    initialized: Boolean(twin),
    twin: twin ? { id: twin.id, mode: twin.mode, activeStickerId: twin.activeStickerId, keepsakeEnabledAt: twin.keepsakeEnabledAt, remindersMuted: twin.remindersMuted, appearancePrompt: twin.appearancePrompt } : null,
    assets: assetsOut,
    postcards: twin?.postcards || [], stickers: twin?.stickers || [], voices: twin?.voices || [], letters: twin?.letters || [],
    messages: twin?.messages.slice().reverse() || [], jobs: twin?.jobs.map(publicJob) || [],
    stats: { ...sourceCounts(twin?.assets || []), stickers: twin?.stickers.filter((s) => s.isAccepted).length || 0, voices: twin?.voices.filter((v) => v.isAccepted).length || 0, unread: twin?.postcards.filter((p) => p.status === "UNREAD").length || 0 },
    orders, capabilities: { ...aiCapabilities(), videoUpload: Boolean(process.env.FFMPEG_PATH) },
  };
}

export async function initializePocket(petId: string, userId: string, key: string) {
  await assertOwner(petId, userId);
  // Never silently reopen an archived/disabled twin during (re)initialization.
  const existing = await prisma.petPocketTwin.findUnique({ where: { petId } });
  if (existing) await assertActive("pocket-twins", existing.id, "POCKET_ARCHIVED");
  const result = await runIdempotent({ userId, key, route: `pocket:${petId}:init`, body: {}, handler: async (tx) => {
    const twin = await tx.petPocketTwin.upsert({ where: { petId }, create: { petId }, update: {} });
    return { statusCode: 200, responseBody: { twinId: twin.id } };
  } });
  return result.responseBody;
}

export async function uploadPocketAsset(petId: string, userId: string, file: File, key: string) {
  const { twin } = await getTwin(petId, userId);
  if ((await prisma.petPocketAsset.count({ where: { twinId: twin.id } })) >= 200) throw new V5ApiError("ASSET_LIMIT", "当前口袋空间素材已满，请先整理已有记录", 409);
  const buffer = Buffer.from(await file.arrayBuffer());
  const body = { sha256: createHash("sha256").update(buffer).digest("hex"), mimeType: file.type };
  const route = `pocket:${petId}:upload`;
  const cached = await prisma.idempotencyRecord.findUnique({ where: { userId_key: { userId, key } } });
  if (cached && cached.expiresAt > new Date()) {
    const hash = createHash("sha256").update(route + JSON.stringify(body)).digest("hex");
    if (cached.requestHash !== hash) throw new V5ApiError("IDEMPOTENCY_KEY_REUSED", "重复提交的内容不同，请重新选择文件", 409);
    return cached.responseBody;
  }
  const prepared = await prepareUpload(buffer, file.type);
  const result = await runIdempotent({ userId, key, route, body, handler: async (tx) => {
    const asset = await tx.petPocketAsset.create({ data: { ...prepared, twinId: twin.id, label: "主人上传的日常片段", sourceType: "OWNER_UPLOAD", metadata: json(prepared.metadata) } });
    return { statusCode: 201, responseBody: { asset: publicAsset(petId, asset) } };
  } });
  return result.responseBody;
}

export function publicJob(job: PetPocketJob) {
  return { id: job.id, kind: job.kind, status: job.status, result: job.result, errorCode: job.errorCode, attempts: job.attempts, createdAt: job.createdAt, finishedAt: job.finishedAt };
}

export async function createCaptureJob(petId: string, userId: string, input: unknown, key: string) {
  const body = captureSchema.parse(input);
  const { twin } = await getTwin(petId, userId);
  if (body.assetId) {
    const asset = await prisma.petPocketAsset.findFirst({ where: { id: body.assetId, twinId: twin.id, sourceType: "OWNER_UPLOAD" } });
    if (!asset) throw new V5ApiError("ASSET_FORBIDDEN", "无法使用这份素材", 403);
    await assertActive("pocket-assets", asset.id, "ASSET_FORBIDDEN");
  }
  if (body.orderId) await completedOrder(body.orderId, petId, userId);
  const result = await runIdempotent({ userId, key, route: `pocket:${petId}:capture`, body, handler: async (tx) => {
    const job = await tx.petPocketJob.create({ data: { twinId: twin.id, kind: "CAPTURE", input: json(body), requestKey: key } });
    return { statusCode: 202, responseBody: publicJob(job) };
  } });
  return result.responseBody;
}

async function completedOrder(orderId: string, petId: string, userId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, ownerId: userId }, include: { tasksV13: true, evidencesV13: true } });
  if (!order || (order.petId !== petId && !order.tasksV13.some((task) => task.subjectKey === petId))) throw new V5ApiError("ORDER_FORBIDDEN", "不能读取其他宠物或他人的订单素材", 403);
  if (!["COMPLETED", "ARCHIVED"].includes(order.status)) throw new V5ApiError("ORDER_NOT_COMPLETED", "主人验收完成后，才能把这次服务收入手账", 409);
  return order;
}

async function sourceFromOrder(orderId: string, pet: Pet, userId: string, twinId: string) {
  const order = await completedOrder(orderId, pet.id, userId);
  const tasks = order.tasksV13.filter((task) => task.subjectKey === pet.id || (!task.subjectKey && order.petId === pet.id));
  const evidence = order.evidencesV13.filter((item) => tasks.some((task) => task.id === item.taskId)).slice(0, 5);
  if (!evidence.length) throw new V5ApiError("NO_SERVICE_MEDIA", "这次服务还没有可用于明信片的照片", 409);
  const assets = [];
  for (const item of evidence) {
    const existing = await prisma.petPocketAsset.findFirst({ where: { twinId, sourceType: "SERVICE_EVIDENCE", sourceRefId: item.id } });
    if (existing) { assets.push(existing); continue; }
    const bytes = await readFile(privateFile(item.previewObjectKey));
    const stored = await writePrivate(bytes, "image/webp");
    assets.push(await prisma.petPocketAsset.create({ data: { ...stored, twinId, kind: "IMAGE", label: "已验收服务实拍", sourceType: "SERVICE_EVIDENCE", sourceRefId: item.id, sourceOrderId: order.id, sourceEvidenceIds: [item.id] } }));
  }
  return { assets, facts: tasks.map((task) => ({ task: task.title, submitted: task.submission, status: task.status })) };
}

/** A durable database claim prevents concurrent polling/retries from creating duplicates. */
export async function processPocketJob(jobId: string) {
  const claim = await prisma.petPocketJob.updateMany({ where: { id: jobId, status: "QUEUED" }, data: { status: "RUNNING", startedAt: new Date(), attempts: { increment: 1 } } });
  if (!claim.count) return;
  const job = await prisma.petPocketJob.findUniqueOrThrow({ where: { id: jobId }, include: { twin: { include: { pet: true } } } });
  try {
    await assertActive("pocket-twins", job.twinId, "POCKET_ARCHIVED");
    if (job.kind === "PORTRAIT" || job.kind === "MOTION") { await processGeneration(job, job.twin.pet); return; }
    const input = captureSchema.parse(job.input);
    const { pet } = job.twin;
    const sourceType = input.orderId ? "SERVICE_ORDER" : "OWNER_UPLOAD";
    const sourceRefId = input.orderId || input.assetId!;
    const prior = await prisma.petCarePostcard.findUnique({ where: { twinId_sourceType_sourceRefId: { twinId: job.twinId, sourceType, sourceRefId } } });
    if (prior) {
      await assertActive("postcards", prior.id, "POSTCARD_ARCHIVED");
      await prisma.petPocketJob.update({ where: { id: job.id }, data: { status: "SUCCEEDED", result: { postcardId: prior.id }, finishedAt: new Date() } });
      return;
    }
    const source = input.orderId ? await sourceFromOrder(input.orderId, pet, pet.ownerId, job.twinId) : {
      assets: await prisma.petPocketAsset.findMany({ where: { id: input.assetId, twinId: job.twinId, sourceType: "OWNER_UPLOAD" } }),
      facts: { ownerNote: input.note, source: "主人上传的日常影像，具体行为以影像和主人说明为准" },
    };
    if (!source.assets.length) throw new V5ApiError("ASSET_NOT_FOUND", "原素材已不可用", 404);
    const primary = source.assets[0];
    if (!(await isRecordActive("pocket-assets", primary.id))) throw new V5ApiError("ASSET_FORBIDDEN", "原素材已被管理员归档或禁用，暂不可用", 409);
    const metadata = record(primary.metadata);
    const displayKey = typeof metadata.previewStorageKey === "string" ? metadata.previewStorageKey : primary.storageKey;
    const poster = primary.kind === "VIDEO" ? await videoPoster(displayKey) : await readFile(privateFile(displayKey));
    const [story, appearance] = await Promise.all([
      generatePostcard(pet, { records: source.facts, ownerNote: input.note }, pet.ownerId, input.orderId),
      inspectAppearance(poster, pet.ownerId),
    ]);
    const stickerFile = await writePrivate(await photoSticker(poster), "image/png");
    const stickerAsset = await prisma.petPocketAsset.create({ data: { ...stickerFile, twinId: job.twinId, kind: "STICKER", label: `${pet.name}的实拍贴纸`, sourceType: "DERIVED", sourceAssetId: primary.id, sourceOrderId: input.orderId, sourceEvidenceIds: primary.sourceEvidenceIds } });
    let exportAsset = stickerAsset;
    if (primary.kind === "VIDEO") {
      const gifFile = await writePrivate(await videoGif(displayKey), "image/gif");
      exportAsset = await prisma.petPocketAsset.create({ data: { ...gifFile, twinId: job.twinId, kind: "STICKER", label: `${pet.name}的动态表情`, sourceType: "DERIVED", sourceAssetId: primary.id, sourceOrderId: input.orderId, sourceEvidenceIds: primary.sourceEvidenceIds } });
    }
    let voiceAsset: PetPocketAsset | null = null;
    let voiceDuration = 0;
    if (input.extractVoice && primary.kind === "VIDEO" && metadata.hasAudio === true) {
      voiceDuration = Math.min(3000, (primary.durationMs || 0) - input.voiceStartMs);
      if (voiceDuration >= 1000) {
        const audio = await extractVoice(displayKey, input.voiceStartMs, voiceDuration);
        const stored = await writePrivate(audio, "audio/wav");
        voiceAsset = await prisma.petPocketAsset.create({ data: { ...stored, twinId: job.twinId, kind: "AUDIO", label: "待你试听确认的原声", durationMs: voiceDuration, sourceType: "DERIVED", sourceAssetId: primary.id, metadata: { startMs: input.voiceStartMs } } });
      }
    }
    const cardId = randomUUID();
    await prisma.$transaction(async (tx) => {
      const card = await tx.petCarePostcard.upsert({ where: { twinId_sourceType_sourceRefId: { twinId: job.twinId, sourceType, sourceRefId } }, update: {}, create: {
        id: cardId, twinId: job.twinId, sourceType, sourceRefId, orderId: input.orderId, title: story.title, storyText: story.story,
        assetIds: source.assets.map((asset) => asset.id), modelMode: story.mode, modelProvider: story.provider, profileVersion: pet.profileVersion,
      } });
      if (card.id === cardId) {
        await tx.petMomentSticker.create({ data: { twinId: job.twinId, postcardId: card.id, title: `${pet.name}的${primary.kind === "VIDEO" ? "动态片刻" : "实拍贴纸"}`, code: `moment-${card.id}`, posterAssetId: stickerAsset.id, exportAssetId: exportAsset.id, motionAssetId: primary.kind === "VIDEO" ? primary.id : null, sourceAssetIds: [primary.id] } });
        if (voiceAsset) await tx.petVoiceClip.create({ data: { twinId: job.twinId, postcardId: card.id, label: "待确认原声片段", assetId: voiceAsset.id, sourceAssetId: primary.id, durationMs: voiceDuration, startMs: input.voiceStartMs } });
      }
      await tx.petPocketAsset.update({ where: { id: primary.id }, data: { metadata: json({ ...metadata, observedTraits: appearance.observedTraits, appearanceMode: appearance.mode }) } });
      if (appearance.description) await tx.petPocketTwin.update({ where: { id: job.twinId }, data: { appearancePrompt: appearance.description } });
      await tx.petPocketJob.update({ where: { id: job.id }, data: { status: "SUCCEEDED", result: { postcardId: card.id, modelMode: story.mode, voiceCandidate: Boolean(voiceAsset) }, finishedAt: new Date() } });
    });
  } catch (error) {
    const code = error instanceof V5ApiError ? error.code : "CAPTURE_FAILED";
    await prisma.petPocketJob.update({ where: { id: job.id }, data: { status: "FAILED", errorCode: code, finishedAt: new Date() } });
  }
}

export async function retryPocketJob(petId: string, userId: string, jobId: string, key: string) {
  const { twin } = await getTwin(petId, userId);
  const route = `pocket:${petId}:job:${jobId}:retry`;
  const cached = await cachedMutation<ReturnType<typeof publicJob>>(userId, key, route, {});
  if (cached.hit) return cached.value;
  const job = await prisma.petPocketJob.findFirst({ where: { id: jobId, twinId: twin.id } });
  if (!job) throw new V5ApiError("JOB_NOT_FOUND", "生成记录不存在", 404);
  const stale = job.status === "RUNNING" && job.startedAt && job.startedAt.getTime() < Date.now() - 5 * 60_000;
  if (job.status !== "FAILED" && job.status !== "QUEUED" && !stale) throw new V5ApiError("JOB_STATE_CONFLICT", "这个任务正在处理或已经完成", 409);
  const result = await runIdempotent({ userId, key, route, body: {}, handler: async (tx) => {
    const changed = await tx.petPocketJob.updateMany({ where: { id: job.id, twinId: twin.id, OR: [{ status: { in: ["FAILED", "QUEUED"] } }, { status: "RUNNING", startedAt: { lt: new Date(Date.now() - 5 * 60_000) } }] }, data: { status: "QUEUED", errorCode: null, finishedAt: null } });
    if (!changed.count) throw new V5ApiError("JOB_STATE_CONFLICT", "这个任务正在处理或已经完成", 409);
    const updated = await tx.petPocketJob.findUniqueOrThrow({ where: { id: job.id } });
    return { statusCode: 202, responseBody: publicJob(updated) };
  } });
  return result.responseBody;
}

export async function collectPostcard(petId: string, userId: string, cardId: string, input: unknown, key: string) {
  const { twin } = await getTwin(petId, userId);
  const body = collectSchema.parse(input);
  const card = await prisma.petCarePostcard.findFirst({ where: { id: cardId, twinId: twin.id }, include: { voices: true } });
  if (!card) throw new V5ApiError("POSTCARD_NOT_FOUND", "明信片不存在", 404);
  await assertActive("postcards", card.id, "POSTCARD_ARCHIVED");
  if (body.confirmedVoiceIds.some((id) => !card.voices.some((voice) => voice.id === id && !voice.deletedAt))) throw new V5ApiError("VOICE_FORBIDDEN", "原声与这封明信片不匹配", 403);
  if (body.confirmedVoiceIds.length > 0) {
    const { activeIds } = await filterActiveIds("voices", body.confirmedVoiceIds);
    if (activeIds.length !== body.confirmedVoiceIds.length) throw new V5ApiError("VOICE_FORBIDDEN", "部分原声已被管理员归档或禁用", 403);
  }
  return (await runIdempotent({ userId, key, route: `pocket:${petId}:collect:${cardId}`, body, handler: async (tx) => {
    await tx.petCarePostcard.update({ where: { id: card.id }, data: { status: "COLLECTED", collectedAt: card.collectedAt || new Date() } });
    await tx.petMomentSticker.updateMany({ where: { postcardId: card.id, twinId: twin.id, deletedAt: null }, data: { isAccepted: true } });
    await tx.petVoiceClip.updateMany({ where: { postcardId: card.id, twinId: twin.id, id: { in: body.confirmedVoiceIds }, deletedAt: null }, data: { isAccepted: true, confirmedAt: new Date() } });
    return { statusCode: 200, responseBody: { collected: true, postcardId: card.id } };
  } })).responseBody;
}

export async function setActiveSticker(petId: string, userId: string, stickerId: string, key: string) {
  const { twin } = await getTwin(petId, userId);
  const sticker = await prisma.petMomentSticker.findFirst({ where: { id: stickerId, twinId: twin.id, isAccepted: true, deletedAt: null } });
  if (!sticker) throw new V5ApiError("STICKER_FORBIDDEN", "请先将这张贴纸收入手账", 403);
  await assertActive("moments", sticker.id, "STICKER_FORBIDDEN");
  return (await runIdempotent({ userId, key, route: `pocket:${petId}:set-active`, body: { stickerId }, handler: async (tx) => {
    await tx.petPocketTwin.update({ where: { id: twin.id }, data: { activeStickerId: sticker.id } });
    return { statusCode: 200, responseBody: { activeStickerId: sticker.id } };
  } })).responseBody;
}

export async function switchPocketMode(petId: string, userId: string, input: unknown, key: string) {
  const { twin } = await getTwin(petId, userId);
  const body = modeSchema.parse(input);
  const route = `pocket:${petId}:mode`;
  const cached = await cachedMutation<{ mode: string; remindersMuted: boolean }>(userId, key, route, body);
  if (cached.hit) return cached.value;
  if (body.mode === "KEEPSAKE" && body.confirmed !== true) throw new V5ApiError("OWNER_CONFIRMATION_REQUIRED", "请由主人再次确认开启星海时光馆", 409);
  if (body.mode === "KEEPSAKE" && await prisma.order.count({ where: { ownerId: userId, status: { in: [...activeOrders] }, OR: [{ petId }, { tasksV13: { some: { subjectKey: petId } } }] } })) {
    throw new V5ApiError("ACTIVE_ORDER_EXISTS", "这只宠物还有进行中的照护订单，请先完成或妥善处理后再开启", 409);
  }
  return (await runIdempotent({ userId, key, route, body, handler: async (tx) => {
    if (body.mode === "KEEPSAKE" && await tx.order.count({ where: { ownerId: userId, status: { in: [...activeOrders] }, OR: [{ petId }, { tasksV13: { some: { subjectKey: petId } } }] } })) {
      throw new V5ApiError("ACTIVE_ORDER_EXISTS", "这只宠物还有进行中的照护订单，请先完成或妥善处理后再开启", 409);
    }
    const updated = await tx.petPocketTwin.update({ where: { id: twin.id }, data: { mode: body.mode, ...(body.mode === "KEEPSAKE" ? { keepsakeEnabledAt: twin.keepsakeEnabledAt || new Date(), remindersMuted: true } : {}) } });
    if (body.mode === "KEEPSAKE") await tx.reminder.updateMany({ where: { petId, status: "pending" }, data: { status: "paused" } });
    await tx.petPocketJob.create({ data: { twinId: twin.id, kind: "MODE_CHANGE", status: "SUCCEEDED", requestKey: `mode-audit-${randomUUID()}`, input: { mode: body.mode, confirmed: body.confirmed === true, actorId: userId }, result: { mode: updated.mode, remindersMuted: updated.remindersMuted }, finishedAt: new Date() } });
    return { statusCode: 200, responseBody: { mode: updated.mode, remindersMuted: updated.remindersMuted } };
  } })).responseBody;
}

export async function pocketChat(petId: string, userId: string, input: unknown, key: string, isLetter = false) {
  const { twin, pet } = await getTwin(petId, userId);
  if (isLetter && !twin.keepsakeEnabledAt) throw new V5ApiError("KEEPSAKE_NOT_ENABLED", "请先由主人开启星海时光馆", 409);
  const parsed = isLetter ? { message: letterSchema.parse(input).content, action: "chat" as const } : chatSchema.parse(input);
  const route = `pocket:${petId}:${isLetter ? "letters" : "chat"}`;
  const cached = await cachedMutation<Prisma.JsonValue>(userId, key, route, parsed);
  if (cached.hit) return cached.value;
  const existing = isLetter ? await prisma.petKeepsakeLetter.findUnique({ where: { twinId_requestKey: { twinId: twin.id, requestKey: key } } }) : await prisma.petPocketMessage.findUnique({ where: { twinId_requestKey: { twinId: twin.id, requestKey: key } } });
  if (existing) {
    const previous = "ownerContent" in existing ? existing.ownerContent : existing.userContent;
    if (previous !== parsed.message) throw new V5ApiError("IDEMPOTENCY_KEY_REUSED", "这次提交的内容已改变，请重试", 409);
    return existing;
  }
  const rawMemories = await prisma.petCarePostcard.findMany({ where: { twinId: twin.id, status: "COLLECTED" }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, storyText: true } });
  const history = await prisma.petPocketMessage.findMany({ where: { twinId: twin.id }, orderBy: { createdAt: "desc" }, take: 5, select: { userContent: true, answer: true } });
  // Chat context must not cite archived/disabled postcards.
  const { activeIds } = await filterActiveIds("postcards", rawMemories.map((m) => m.id));
  const activeSet = new Set(activeIds);
  const memories = rawMemories.filter((m) => activeSet.has(m.id));
  const reply = await companionReply({ pet, mode: isLetter ? "KEEPSAKE" : twin.mode, message: parsed.message, memories, history: history.reverse(), userId, letter: isLetter });
  const result = await runIdempotent({ userId, key, route, body: parsed, handler: async (tx) => {
    if (isLetter) {
      const letter = await tx.petKeepsakeLetter.create({ data: { twinId: twin.id, ownerContent: parsed.message, replyContent: reply.answer, modelMode: reply.mode, modelProvider: reply.provider, citedPostcardId: reply.citedPostcardId, requestKey: key } });
      return { statusCode: 201, responseBody: json(letter) };
    }
    const message = await tx.petPocketMessage.create({ data: { twinId: twin.id, userContent: parsed.message, answer: reply.answer, emotionCode: reply.emotionCode, modelMode: reply.mode, modelProvider: reply.provider, citedPostcardId: reply.citedPostcardId, requestKey: key } });
    return { statusCode: 201, responseBody: json(message) };
  } });
  return result.responseBody;
}

export async function editVoice(petId: string, userId: string, voiceId: string, input: unknown, key: string, remove = false) {
  const { twin } = await getTwin(petId, userId);
  const body = remove ? {} : voiceEditSchema.parse(input);
  const route = `pocket:${petId}:voice:${voiceId}:${remove ? "delete" : "rename"}`;
  const cached = await cachedMutation<{ updated: boolean }>(userId, key, route, body);
  if (cached.hit) return cached.value;
  const voice = await prisma.petVoiceClip.findFirst({ where: { id: voiceId, twinId: twin.id, deletedAt: null } });
  if (!voice) throw new V5ApiError("VOICE_NOT_FOUND", "原声不存在", 404);
  await assertActive("voices", voice.id, "VOICE_FORBIDDEN");
  return (await runIdempotent({ userId, key, route, body, handler: async (tx) => {
    await tx.petVoiceClip.update({ where: { id: voice.id }, data: remove ? { deletedAt: new Date() } : body });
    return { statusCode: 200, responseBody: { updated: true } };
  } })).responseBody;
}

export async function pocketAssetForOwner(petId: string, userId: string, assetId: string) {
  const { twin } = await getTwin(petId, userId);
  const asset = await prisma.petPocketAsset.findFirst({ where: { id: assetId, twinId: twin.id } });
  if (!asset) throw new V5ApiError("ASSET_FORBIDDEN", "无权查看这份素材", 403);
  // Direct reads by a live owner are the consumer surface: archived/disabled assets
  // must deny rather than stream bytes, while authorization above ran first.
  await assertActive("pocket-assets", asset.id, "ASSET_FORBIDDEN");
  const metadata = record(asset.metadata);
  return { asset, key: typeof metadata.previewStorageKey === "string" ? metadata.previewStorageKey : asset.storageKey, mimeType: typeof metadata.previewMimeType === "string" ? metadata.previewMimeType : asset.mimeType };
}

export async function jobForOwner(petId: string, userId: string, jobId: string) {
  const { twin } = await getTwin(petId, userId);
  const job = await prisma.petPocketJob.findFirst({ where: { id: jobId, twinId: twin.id } });
  if (!job) throw new V5ApiError("JOB_NOT_FOUND", "生成记录不存在", 404);
  return publicJob(job);
}

export async function stickerForExport(petId: string, userId: string, stickerId: string) {
  const { twin } = await getTwin(petId, userId);
  const sticker = await prisma.petMomentSticker.findFirst({ where: { id: stickerId, twinId: twin.id, isAccepted: true, deletedAt: null } });
  if (!sticker) throw new V5ApiError("STICKER_FORBIDDEN", "请先将贴纸收入手账后再保存", 403);
  await assertActive("moments", sticker.id, "STICKER_FORBIDDEN");
  return { sticker, ...await pocketAssetForOwner(petId, userId, sticker.exportAssetId || sticker.posterAssetId) };
}

export const requestSchemas = { captureSchema, chatSchema, collectSchema, letterSchema, modeSchema };
export const emptyBody = z.object({}).strict();

export async function createGenerationJob(petId: string, userId: string, input: unknown, key: string) {
  const body = generationSchema.parse(input);
  const { twin } = await getTwin(petId, userId);
  const capabilities = process.env.AI_MODE === "fake" ? { image: false, video: false } : mediaCapabilities();
  if (!capabilities[body.kind === "PORTRAIT" ? "image" : "video"]) throw new V5ApiError("MEDIA_NOT_CONFIGURED", "专属形象生成服务尚未配置；已上传的照片和视频仍可直接收藏、播放", 503);
  const source = await prisma.petPocketAsset.findFirst({ where: { id: body.sourceAssetId, twinId: twin.id, kind: { in: ["IMAGE", "STICKER"] } } });
  if (!source) throw new V5ApiError("ASSET_FORBIDDEN", "请选择这只宠物已有的照片或形象", 403);
  await assertActive("pocket-assets", source.id, "ASSET_FORBIDDEN");
  const card = await prisma.petCarePostcard.findFirst({ where: { twinId: twin.id, assetIds: { has: source.id } } });
  if (!card) throw new V5ApiError("SOURCE_NOT_COLLECTED", "请先为这份原影像制作明信片，再生成专属形象", 409);
  await assertActive("postcards", card.id, "POSTCARD_ARCHIVED");
  const route = `pocket:${petId}:generation`;
  const cached = await cachedMutation<ReturnType<typeof publicJob>>(userId, key, route, body);
  if (cached.hit) return cached.value;
  if (await prisma.petPocketJob.count({ where: { twinId: twin.id, kind: { in: ["PORTRAIT", "MOTION"] }, status: { in: ["QUEUED", "RUNNING"] } } })) throw new V5ApiError("GENERATION_IN_PROGRESS", "已有一份形象正在生成，请先等它完成", 409);
  return (await runIdempotent({ userId, key, route, body, handler: async (tx) => {
    const job = await tx.petPocketJob.create({ data: { twinId: twin.id, kind: body.kind, input: json(body), requestKey: key } });
    return { statusCode: 202, responseBody: publicJob(job) };
  } })).responseBody;
}

async function processGeneration(job: PetPocketJob, pet: Pet) {
  if (process.env.AI_MODE === "fake") throw new V5ApiError("MEDIA_DISABLED_IN_RULE_MODE", "规则模式不调用计费媒体服务", 503);
  const input = generationSchema.parse(job.input);
  const source = await prisma.petPocketAsset.findFirstOrThrow({ where: { id: input.sourceAssetId, twinId: job.twinId } });
  if (!(await isRecordActive("pocket-assets", source.id))) throw new V5ApiError("ASSET_FORBIDDEN", "原素材已被管理员归档或禁用，暂不可用", 409);
  const card = await prisma.petCarePostcard.findFirstOrThrow({ where: { twinId: job.twinId, assetIds: { has: source.id } } });
  if (!(await isRecordActive("postcards", card.id))) throw new V5ApiError("POSTCARD_ARCHIVED", "明信片已被管理员归档或禁用，暂不可用", 409);
  const metadata = record(source.metadata);
  const key = typeof metadata.previewStorageKey === "string" ? metadata.previewStorageKey : source.storageKey;
  const sourceBytes = await readFile(privateFile(key));
  const mimeType = typeof metadata.previewMimeType === "string" ? metadata.previewMimeType : source.mimeType;
  const setting = input.style === "KEEPSAKE" ? "写实级宠物肖像，深蓝星夜窗台、暖琥珀小夜灯，主体占主要画面。" : "燕麦白暖色手账绘本，宠物前爪搭在木质书桌边，柔和午后阳光。";
  const motions = { calm: "自然呼吸与轻轻眨眼", affectionate: "轻轻歪头蹭手，眯眼满足", curious: "好奇歪头看碗", shy: "慢热地轻轻转耳", sleepy: "安静趴下打盹" };
  const twin = await prisma.petPocketTwin.findUniqueOrThrow({ where: { id: job.twinId } });
  const prompt = `${setting}严格以参考图为外观依据，保留毛色、耳型、眼色、体型。锁定外观特点：${twin.appearancePrompt?.slice(0, 1000) || "以参考图为准，不猜测不可见特征"}。${motions[input.emotion]}。无文字、无水印、不添加人类、无多余肢体。生成画面属于数字陪伴素材，不冒充原始实拍。`;
  let output: Buffer, outputMime: string, provider: string, model: string;
  if (job.kind === "PORTRAIT") {
    const result = await generatePetPortrait({ source: sourceBytes, mimeType, prompt, style: input.style });
    output = result.image; outputMime = result.mimeType; provider = result.provider; model = result.model;
  } else {
    let remote = record(job.result);
    if (!remote.vendorTaskId) {
      if (remote.phase === "SUBMITTING") throw new V5ApiError("MEDIA_SUBMISSION_UNCERTAIN", "上游提交结果待核对，请勿重复创建计费任务", 409);
      await prisma.petPocketJob.update({ where: { id: job.id }, data: { result: { phase: "SUBMITTING" } } });
      const submitted = await submitPetMotion({ source: sourceBytes, mimeType, prompt });
      remote = { ...submitted, phase: "POLLING" };
      await prisma.petPocketJob.update({ where: { id: job.id }, data: { result: json(remote) } });
    }
    provider = String(remote.provider || "credit-media"); model = String(remote.model || "");
    const deadline = Date.now() + 4 * 60_000;
    for (;;) {
      const result = await readPetMotion(String(remote.vendorTaskId));
      if (result.status === "FAILED") throw new V5ApiError("MEDIA_GENERATION_FAILED", "这次动态生成没有成功，原素材仍保留", 502);
      if (result.status === "SUCCEEDED" && result.video) { output = result.video; outputMime = "video/mp4"; break; }
      if (Date.now() >= deadline) throw new V5ApiError("MEDIA_STILL_PROCESSING", "上游仍在生成，可以稍后继续查询同一任务", 503);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  const stored = await writePrivate(output, outputMime);
  const generated = await prisma.petPocketAsset.create({ data: { ...stored, twinId: job.twinId, kind: job.kind === "MOTION" ? "MOTION" : "IMAGE", label: job.kind === "MOTION" ? "AI 生成的专属动态" : "AI 生成的专属形象", sourceType: "GENERATED", sourceAssetId: source.id, sourceOrderId: card.orderId, sourceEvidenceIds: source.sourceEvidenceIds, metadata: { provider, model, renderStyle: input.style, emotion: input.emotion } } });
  const posterBytes = job.kind === "MOTION" ? await videoPoster(generated.storageKey) : output;
  const posterFile = await writePrivate(await photoSticker(posterBytes), "image/png");
  const poster = await prisma.petPocketAsset.create({ data: { ...posterFile, twinId: job.twinId, kind: "STICKER", label: "AI 形象预览贴纸", sourceType: "GENERATED", sourceAssetId: source.id, metadata: { renderStyle: input.style, emotion: input.emotion, stageAssetId: generated.id } } });
  let exportAsset = poster;
  if (job.kind === "MOTION") {
    const gif = await writePrivate(await videoGif(generated.storageKey), "image/gif");
    exportAsset = await prisma.petPocketAsset.create({ data: { ...gif, twinId: job.twinId, kind: "STICKER", label: "AI 动态表情", sourceType: "GENERATED", sourceAssetId: source.id } });
  }
  await prisma.$transaction(async (tx) => {
    const sticker = await tx.petMomentSticker.create({ data: { twinId: job.twinId, postcardId: card.id, title: `${pet.name}的${job.kind === "MOTION" ? "专属动态" : "专属形象"}`, code: `generated-${job.id}`, posterAssetId: poster.id, motionAssetId: job.kind === "MOTION" ? generated.id : null, exportAssetId: exportAsset.id, sourceAssetIds: [source.id] } });
    await tx.petCarePostcard.update({ where: { id: card.id }, data: { status: "UNREAD" } });
    await tx.petPocketJob.update({ where: { id: job.id }, data: { status: "SUCCEEDED", result: { postcardId: card.id, stickerId: sticker.id, assetId: generated.id, generated: true }, finishedAt: new Date() } });
  });
}
