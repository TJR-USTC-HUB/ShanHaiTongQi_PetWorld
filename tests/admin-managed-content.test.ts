import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import sharp from "sharp";
import { prisma } from "@/server/db";
import {
  createManagedContent,
  updateManagedContent,
  uploadManagedContent,
  type ContentActor,
} from "@/server/admin/managed-content";

// ---- fixtures -------------------------------------------------------------

const stamp = randomUUID().slice(0, 8);
const createdUserIds: string[] = [];
const createdAdminIds: string[] = [];
const createdPetIds: string[] = [];
const createdTwinIds: string[] = [];
const createdMediaKeys: string[] = [];
const tempDirs: string[] = [];

let adminId = "";
let ownerId = "";
let strangerId = "";
let petA = "";
let petB = "";
let twinA = "";
let twinB = "";

function actor(): ContentActor {
  return { id: adminId, role: "SUPER" };
}

function key(label: string): string {
  return `test_${label}_${stamp}_${randomUUID().slice(0, 6)}`;
}

async function pngBuffer(width = 8, height = 8): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 20, g: 120, b: 200 } } })
    .png()
    .toBuffer();
}

function wavBuffer(seconds = 1): Buffer {
  const sampleRate = 8000;
  const samples = sampleRate * seconds;
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i += 1) {
    const v = Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}

function fileFrom(buffer: Buffer, type: string, name: string): File {
  return new File([new Uint8Array(buffer)], name, { type });
}

async function expectRejects(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  const admin = await prisma.adminAccount.create({
    data: { username: `super_${stamp}`, passwordHash: "x", displayName: "super", role: "SUPER", status: "ACTIVE" },
  });
  adminId = admin.id;
  createdAdminIds.push(admin.id);

  const owner = await prisma.user.create({ data: { displayName: `owner_${stamp}` } });
  ownerId = owner.id;
  createdUserIds.push(owner.id);

  const stranger = await prisma.user.create({ data: { displayName: `stranger_${stamp}` } });
  strangerId = stranger.id;
  createdUserIds.push(stranger.id);

  const a = await prisma.pet.create({
    data: { ownerId, slug: `pet-a-${stamp}`, name: "咪咪", species: "cat", profile: { color: "橘" }, publicPrefs: {} },
  });
  petA = a.id;
  createdPetIds.push(a.id);

  const b = await prisma.pet.create({
    data: { ownerId, slug: `pet-b-${stamp}`, name: "汪汪", species: "dog", profile: { color: "黑" }, publicPrefs: {} },
  });
  petB = b.id;
  createdPetIds.push(b.id);

  const ta = await prisma.petPocketTwin.create({ data: { petId: petA } });
  twinA = ta.id;
  createdTwinIds.push(ta.id);

  const tb = await prisma.petPocketTwin.create({ data: { petId: petB } });
  twinB = tb.id;
  createdTwinIds.push(tb.id);
});

afterAll(async () => {
  // Only touch ids/rows created by this test.
  await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: { in: createdAdminIds } } });
  await prisma.adminActionLog.deleteMany({ where: { adminId: { in: createdAdminIds } } });
  await prisma.managedRecordState.deleteMany({
    where: { OR: [{ recordId: { in: [...createdTwinIds, ...createdPetIds] } }, { changedByAdminId: { in: createdAdminIds } }] },
  });
  await prisma.petCarePostcard.deleteMany({ where: { twinId: { in: createdTwinIds } } });
  await prisma.petMomentSticker.deleteMany({ where: { twinId: { in: createdTwinIds } } });
  await prisma.petVoiceClip.deleteMany({ where: { twinId: { in: createdTwinIds } } });
  await prisma.petPocketAsset.deleteMany({ where: { twinId: { in: createdTwinIds } } });
  await prisma.agentSession.deleteMany({ where: { ownerId: { in: createdUserIds } } });
  await prisma.media.deleteMany({ where: { ownerId: { in: createdUserIds } } });
  await prisma.providerApplication.deleteMany({ where: { applicantId: { in: createdUserIds } } });
  await prisma.petPocketTwin.deleteMany({ where: { id: { in: createdTwinIds } } });
  await prisma.pet.deleteMany({ where: { id: { in: createdPetIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.adminAccount.deleteMany({ where: { id: { in: createdAdminIds } } });
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

// ---- A: conversations + provider applications ------------------------------

describe("createManagedContent - conversations & provider applications", () => {
  it("creates a conversation in INTAKE context and replays idempotently", async () => {
    const idem = key("conv");
    const first = await createManagedContent(actor(), "conversations", {
      data: { ownerId }, reason: "后台协助开启会话", idempotencyKey: idem,
    });
    expect(first.id).toBeTruthy();

    const session = await prisma.agentSession.findUnique({ where: { id: first.id }, select: { ownerId: true, phase: true, orderId: true, context: true } });
    expect(session?.ownerId).toBe(ownerId);
    expect(session?.phase).toBe("INTAKE");
    const ctx = session?.context as { pets?: Array<{ petId: string }> };
    expect(Array.isArray(ctx.pets)).toBe(true);
    expect(ctx.pets!.map((p) => p.petId)).toEqual(expect.arrayContaining([petA, petB]));

    const replay = await createManagedContent(actor(), "conversations", {
      data: { ownerId }, reason: "后台协助开启会话", idempotencyKey: idem,
    });
    expect(replay.id).toBe(first.id);
    const count = await prisma.agentSession.count({ where: { ownerId } });
    expect(count).toBe(1);

    await expectRejects(
      createManagedContent(actor(), "conversations", {
        data: { ownerId: strangerId }, reason: "后台协助开启会话", idempotencyKey: idem,
      }),
      "IDEMPOTENCY_CONFLICT",
    );
  });

  it("creates a pending provider application and keeps status pending after edit; rejects review writes", async () => {
    const idem = key("app");
    const created = await createManagedContent(actor(), "provider-applications", {
      data: {
        applicantId: ownerId,
        bio: "三年上门喂猫经验",
        priceText: "每次 80 元",
        serviceTypes: ["home_feeding"],
        species: ["cat"],
        districts: ["朝阳区"],
      },
      reason: "代申请人建档",
      idempotencyKey: idem,
    });

    const row = await prisma.providerApplication.findUnique({ where: { id: created.id }, select: { status: true, version: true, bio: true } });
    expect(row?.status).toBe("pending");

    const updated = await updateManagedContent(actor(), "provider-applications", created.id, {
      data: { bio: "五年上门喂猫经验" },
      reason: "更正申请简介",
      idempotencyKey: key("app-upd"),
      expectedRevision: 0,
    });
    expect(updated.revision).toBe(1);
    const after = await prisma.providerApplication.findUnique({ where: { id: created.id }, select: { status: true, bio: true, version: true } });
    expect(after?.status).toBe("pending");
    expect(after?.bio).toBe("五年上门喂猫经验");
    expect(after!.version).toBeGreaterThan(row!.version);

    await expectRejects(
      updateManagedContent(actor(), "provider-applications", created.id, {
        data: { status: "approved" },
        reason: "尝试写入审核决定",
        idempotencyKey: key("app-review"),
        expectedRevision: 1,
      }),
      "FIELD_FORBIDDEN",
    );
  });
});

// ---- A2: concurrent same-key conversation creation ------------------------

describe("createManagedContent - concurrent same-key conversations", () => {
  it("collapses parallel same-key requests to one session + one audit, returns stored id, rejects changed payload", async () => {
    const idem = key("conv-parallel");

    const beforeCount = await prisma.agentSession.count({ where: { ownerId } });
    const [r1, r2] = await Promise.all([
      createManagedContent(actor(), "conversations", { data: { ownerId }, reason: "并发协助开启会话", idempotencyKey: idem }),
      createManagedContent(actor(), "conversations", { data: { ownerId }, reason: "并发协助开启会话", idempotencyKey: idem }),
    ]);

    expect(r1.id).toBe(r2.id);

    const sessions = await prisma.agentSession.findMany({
      where: { ownerId },
      select: { id: true },
    });
    expect(sessions.map((s) => s.id)).toContain(r1.id);
    expect(sessions.length).toBe(beforeCount + 1);
    const sessionCount = await prisma.agentSession.count({ where: { id: r1.id } });
    expect(sessionCount).toBe(1);

    const requestKeyHash = createHash("sha256").update(`CONTENT_CREATE:conversations:${adminId}:${idem}`).digest("hex");
    const requestKey = `CONTENT_CREATE:conversations:${requestKeyHash}`;
    const jobCount = await prisma.dataMaintenanceJob.count({ where: { requestKey } });
    expect(jobCount).toBe(1);
    const auditCount = await prisma.adminActionLog.count({
      where: { adminId, action: "CONTENT_CREATE:conversations", targetId: r1.id },
    });
    expect(auditCount).toBe(1);

    // Same key + different payload must conflict and never touch the session.
    await expectRejects(
      createManagedContent(actor(), "conversations", { data: { ownerId: strangerId }, reason: "并发协助开启会话", idempotencyKey: idem }),
      "IDEMPOTENCY_CONFLICT",
    );
    const stillOne = await prisma.agentSession.count({ where: { id: r1.id } });
    expect(stillOne).toBe(1);
  });
});

// ---- B: pocket assets / postcards / moments -------------------------------

describe("pocket content creation with real assets", () => {
  it("uploads a real PNG asset, builds a manual postcard and a moment, replays update idempotently", async () => {
    const png = await pngBuffer();
    const uploaded = await uploadManagedContent(actor(), "pocket-assets", twinA, {
      file: fileFrom(png, "image/png", `asset-${stamp}.png`),
      data: { label: "实拍" },
      reason: "后台上传实拍素材",
      idempotencyKey: key("asset"),
    });

    const asset = await prisma.petPocketAsset.findUnique({ where: { id: uploaded.id }, select: { kind: true, sha256: true, byteLength: true, storageKey: true } });
    expect(asset?.kind).toBe("IMAGE");
    expect(asset?.sha256).toBe(createHash("sha256").update(png).digest("hex"));
    expect(asset?.byteLength).toBe(png.byteLength);
    expect(asset?.storageKey).toBeTruthy();

    const postcard = await createManagedContent(actor(), "postcards", {
      data: { twinId: twinA, title: `手工明信片-${stamp}`, storyText: "今天我们一起去公园。", assetIds: [uploaded.id] },
      reason: "后台创建人工明信片",
      idempotencyKey: key("postcard"),
    });
    const pc = await prisma.petCarePostcard.findUnique({ where: { id: postcard.id }, select: { sourceType: true, modelMode: true, assetIds: true } });
    expect(pc?.sourceType).toBe("ADMIN_MANUAL");
    expect(pc?.modelMode).toBe("manual");
    expect(pc?.assetIds).toEqual([uploaded.id]);

    const moment = await createManagedContent(actor(), "moments", {
      data: { postcardId: postcard.id, posterAssetId: uploaded.id, title: `贴纸-${stamp}` },
      reason: "后台创建真实贴纸",
      idempotencyKey: key("moment"),
    });
    const sticker = await prisma.petMomentSticker.findUnique({ where: { id: moment.id }, select: { posterAssetId: true, isAccepted: true } });
    expect(sticker?.posterAssetId).toBe(uploaded.id);
    expect(sticker?.isAccepted).toBe(false);

    const updKey = key("moment-upd");
    const first = await updateManagedContent(actor(), "moments", moment.id, {
      data: { title: "新标题" }, reason: "更正贴纸标题", idempotencyKey: updKey, expectedRevision: 0,
    });
    expect(first.revision).toBe(1);
    const replay = await updateManagedContent(actor(), "moments", moment.id, {
      data: { title: "新标题" }, reason: "更正贴纸标题", idempotencyKey: updKey, expectedRevision: 0,
    });
    expect(replay.revision).toBe(1);
    const state = await prisma.managedRecordState.findUnique({ where: { resource_recordId: { resource: "moments", recordId: moment.id } }, select: { revision: true } });
    expect(state?.revision).toBe(1);
  });

  it("rejects cross-twin assets without writing", async () => {
    const buf = await pngBuffer();
    const foreign = await uploadManagedContent(actor(), "pocket-assets", twinB, {
      file: fileFrom(buf, "image/png", `foreign-${stamp}.png`),
      data: { label: "他宠素材" },
      reason: "后台上传他宠素材",
      idempotencyKey: key("asset-b"),
    });
    const before = await prisma.petCarePostcard.count({ where: { twinId: twinA } });
    await expectRejects(
      createManagedContent(actor(), "postcards", {
        data: { twinId: twinA, title: "越界素材", storyText: "不该写入", assetIds: [foreign.id] },
        reason: "尝试跨孪生引用",
        idempotencyKey: key("bad-postcard"),
      }),
      "FK_NOT_FOUND",
    );
    const after = await prisma.petCarePostcard.count({ where: { twinId: twinA } });
    expect(after).toBe(before);
  });
});

// ---- C: media uploads -----------------------------------------------------

describe("media uploads", () => {
  it("upload/hash a real image and reject forged fields, bad MIME and wrong parent", async () => {
    const png = await pngBuffer(16, 16);
    const media = await uploadManagedContent(actor(), "media", ownerId, {
      file: fileFrom(png, "image/png", `media-${stamp}.png`),
      data: { visibility: "PRIVATE" },
      reason: "后台补充照片",
      idempotencyKey: key("media"),
    });
    const row = await prisma.media.findUnique({ where: { id: media.id }, select: { storageKey: true, sizeBytes: true, mimeType: true, ownerId: true } });
    expect(row?.ownerId).toBe(ownerId);
    expect(row?.mimeType).toContain("image/");
    expect(row?.sizeBytes).toBeGreaterThan(0);
    expect(row?.storageKey).toBeTruthy();
    createdMediaKeys.push(row!.storageKey);

    // storageKey/sha256 in data are now strictly forbidden (FIELD_FORBIDDEN), and nothing is written.
    const png2 = await pngBuffer(9, 9);
    const beforeForgedCount = await prisma.media.count({ where: { ownerId } });
    await expectRejects(
      uploadManagedContent(actor(), "media", ownerId, {
        file: fileFrom(png2, "image/png", `media2-${stamp}.png`),
        data: { visibility: "PRIVATE", storageKey: "evil/key" } as Record<string, unknown>,
        reason: "后台上传伪造存储键",
        idempotencyKey: key("media-forged"),
      }),
      "FIELD_FORBIDDEN",
    );
    await expectRejects(
      uploadManagedContent(actor(), "media", ownerId, {
        file: fileFrom(png2, "image/png", `media3-${stamp}.png`),
        data: { visibility: "PRIVATE", sha256: "deadbeef" } as Record<string, unknown>,
        reason: "后台上传伪造哈希",
        idempotencyKey: key("media-forged-sha"),
      }),
      "FIELD_FORBIDDEN",
    );
    const afterForgedCount = await prisma.media.count({ where: { ownerId } });
    expect(afterForgedCount).toBe(beforeForgedCount);

    await expectRejects(
      uploadManagedContent(actor(), "media", ownerId, {
        file: fileFrom(Buffer.from("not an image"), "text/plain", "x.txt"),
        data: {}, reason: "错误类型上传", idempotencyKey: key("media-bad"),
      }),
      "UNSUPPORTED_MEDIA",
    );
    await expectRejects(
      uploadManagedContent(actor(), "media", "missing-owner-id", {
        file: fileFrom(png, "image/png", "y.png"),
        data: {}, reason: "错误父引用", idempotencyKey: key("media-noparent"),
      }),
      "FK_NOT_FOUND",
    );
  });
});

// ---- D: voice uploads -----------------------------------------------------

describe("voice uploads", () => {
  it("uploads a real 1s WAV, probes duration, isAccepted=false, unknown field rejected", async () => {
    const pc = await createManagedContent(actor(), "postcards", {
      data: { twinId: twinA, title: `声音明信片-${stamp}`, storyText: "听我说。", assetIds: [] },
      reason: "后台创建声音明信片",
      idempotencyKey: key("pc-voice"),
    });

    const wav = wavBuffer(1);
    const clip = await uploadManagedContent(actor(), "voices", pc.id, {
      file: fileFrom(wav, "audio/wav", `voice-${stamp}.wav`),
      data: { label: "原声", moodTag: "calm" },
      reason: "上传真实原声",
      idempotencyKey: key("voice"),
    });
    const voice = await prisma.petVoiceClip.findUnique({ where: { id: clip.id }, select: { durationMs: true, isAccepted: true, moodTag: true, assetId: true, twinId: true, postcardId: true } });
    expect(voice?.isAccepted).toBe(false);
    // Real moodTag is persisted, not collapsed to a default.
    expect(voice?.moodTag).toBe("calm");
    // duration is probed from real FFmpeg output, not trusted from client
    expect(voice?.durationMs).toBeGreaterThan(0);
    expect(voice?.postcardId).toBe(pc.id);
    expect(voice?.twinId).toBe(twinA);
    const asset = await prisma.petPocketAsset.findUnique({ where: { id: voice!.assetId }, select: { kind: true, durationMs: true, metadata: true } });
    expect(asset?.kind).toBe("AUDIO");
    expect(asset?.durationMs).toBeGreaterThan(0);
    const meta = (asset?.metadata ?? {}) as { moodTag?: string };
    expect(meta.moodTag).toBe("calm");

    // No owner confirmation surface exposed by admin route: verify the admin
    // cannot flip isAccepted through managed-content (unknown field reject).
    await expectRejects(
      uploadManagedContent(actor(), "voices", pc.id, {
        file: fileFrom(wavBuffer(1), "audio/wav", `voice2-${stamp}.wav`),
        data: { label: "原声2", unknownDurationHint: 12345 } as Record<string, unknown>,
        reason: "夹带未知字段",
        idempotencyKey: key("voice-unknown"),
      }),
      "FIELD_FORBIDDEN",
    );

    // Client-supplied durationMs is strictly forbidden (must be probed server-side), no row written.
    const beforeForgedDuration = await prisma.petVoiceClip.count({ where: { postcardId: pc.id } });
    await expectRejects(
      uploadManagedContent(actor(), "voices", pc.id, {
        file: fileFrom(wavBuffer(1), "audio/wav", `voice3-${stamp}.wav`),
        data: { label: "原声3", durationMs: 999999 } as Record<string, unknown>,
        reason: "伪造音频时长",
        idempotencyKey: key("voice-forged-duration"),
      }),
      "FIELD_FORBIDDEN",
    );
    const afterForgedDuration = await prisma.petVoiceClip.count({ where: { postcardId: pc.id } });
    expect(afterForgedDuration).toBe(beforeForgedDuration);
  });
});

// ---- E: twin guardrails ---------------------------------------------------

describe("pocket twin guardrails", () => {
  it("blocks KEEPSAKE admin confirm, inactive SUPPORT creation and stale revision overwrite", async () => {
    await prisma.petPocketTwin.update({ where: { id: twinA }, data: { mode: "KEEPSAKE", keepsakeEnabledAt: new Date() } });
    await expectRejects(
      updateManagedContent(actor(), "pocket-twins", twinA, {
        data: { appearancePrompt: "新外观" }, reason: "纪念模式直接修改", idempotencyKey: key("keepsake"), expectedRevision: 0,
      }),
      "OWNER_CONFIRMATION_REQUIRED",
    );

    // stale expectedRevision is rejected and does not overwrite data
    const okUpdate = await updateManagedContent(actor(), "pocket-twins", twinB, {
      data: { appearancePrompt: "棕色卷毛" }, reason: "正常更正外观", idempotencyKey: key("twin-upd"), expectedRevision: 0,
    });
    expect(okUpdate.revision).toBe(1);
    const before = await prisma.petPocketTwin.findUnique({ where: { id: twinB }, select: { appearancePrompt: true } });
    expect(before?.appearancePrompt).toBe("棕色卷毛");
    await expectRejects(
      updateManagedContent(actor(), "pocket-twins", twinB, {
        data: { appearancePrompt: "被覆盖" }, reason: "用陈旧版本覆盖", idempotencyKey: key("twin-stale"), expectedRevision: 0,
      }),
      "REVISION_CONFLICT",
    );
    const after = await prisma.petPocketTwin.findUnique({ where: { id: twinB }, select: { appearancePrompt: true } });
    expect(after?.appearancePrompt).toBe("棕色卷毛");

    // inactive SUPPORT admin cannot create content at all
    const support = await prisma.adminAccount.create({
      data: { username: `support_${stamp}`, passwordHash: "x", displayName: "support", role: "SUPPORT", status: "DISABLED" },
    });
    createdAdminIds.push(support.id);
    await expectRejects(
      createManagedContent({ id: support.id, role: "SUPER" }, "conversations", {
        data: { ownerId }, reason: "不活跃管理员尝试", idempotencyKey: key("inactive"),
      }),
      "FORBIDDEN",
    );
  });
});
