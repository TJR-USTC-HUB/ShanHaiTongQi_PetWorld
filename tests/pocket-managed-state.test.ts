import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import {
  collectPostcard,
  editVoice,
  getTwin,
  pocketState,
  setActiveSticker,
  initializePocket,
  pocketAssetForOwner,
  stickerForExport,
} from "@/server/pocket/service";

/**
 * Real PostgreSQL integration coverage for pocket-twin managed archive gates.
 *
 * Only the shared ManagedRecordState + the pocket service exports used at
 * runtime are exercised: no mocks, no AI/media calls. Every assertion calls
 * the same production gate the app relies on.
 *
 * Isolation: unique scope tag prefixes fixtures; cleanup removes only ids this
 * file created (managed states, pocket rows, pet, user). Shared tables are
 * never truncated.
 */

const scope = `pocket-managed-${randomUUID()}`;

const created = {
  userIds: [] as string[],
  petIds: [] as string[],
  twinIds: [] as string[],
  assetIds: [] as string[],
  stickerIds: [] as string[],
  voiceIds: [] as string[],
  postcardIds: [] as string[],
  states: [] as Array<{ resource: string; recordId: string }>,
};

let userId = "";
let petId = "";
let twinId = "";
let posterAssetId = "";
let stageAssetId = "";
let stickerId = "";
let voiceId = "";
let postcardId = "";
const key = (suffix: string) => `${scope}-${suffix}-${randomUUID()}`.slice(0, 100);

async function trackState(resource: string, recordId: string) {
  if (!created.states.some((s) => s.resource === resource && s.recordId === recordId)) {
    created.states.push({ resource, recordId });
  }
}

async function setState(resource: string, recordId: string, input: { archivedAt?: Date | null; disabledAt?: Date | null }) {
  await prisma.managedRecordState.upsert({
    where: { resource_recordId: { resource, recordId } },
    create: {
      resource,
      recordId,
      reason: "pocket 运行时门禁集成测试",
      changedByAdminId: "test",
      archivedAt: input.archivedAt ?? null,
      disabledAt: input.disabledAt ?? null,
    },
    update: {
      archivedAt: input.archivedAt ?? null,
      disabledAt: input.disabledAt ?? null,
      revision: { increment: 1 },
    },
  });
  await trackState(resource, recordId);
}

async function clearState(resource: string, recordId: string) {
  await prisma.managedRecordState.deleteMany({ where: { resource, recordId } });
  created.states = created.states.filter((s) => !(s.resource === resource && s.recordId === recordId));
}

async function denial<T>(p: Promise<T>): Promise<unknown> {
  return p.catch((e: unknown) => e);
}

beforeAll(async () => {
  const owner = await prisma.user.create({
    data: { displayName: `${scope}-owner`, demoKey: `${scope}-owner-${randomUUID()}` },
  });
  created.userIds.push(owner.id);
  userId = owner.id;

  const pet = await prisma.pet.create({
    data: { ownerId: userId, slug: scope, name: `${scope}-pet`, species: "猫", profile: {}, publicPrefs: { isPublic: false } },
  });
  created.petIds.push(pet.id);
  petId = pet.id;

  const twin = await prisma.petPocketTwin.create({ data: { petId } });
  created.twinIds.push(twin.id);
  twinId = twin.id;

  const poster = await prisma.petPocketAsset.create({
    data: {
      twinId,
      kind: "STICKER",
      label: "测试预览贴纸",
      sourceType: "GENERATED",
      storageKey: `${scope}/poster.png`,
      byteLength: 100,
      mimeType: "image/png",
      sha256: randomUUID().replace(/-/g, "").repeat(2).slice(0, 64),
      metadata: { stageAssetId: null },
    },
  });
  created.assetIds.push(poster.id);
  posterAssetId = poster.id;

  const stage = await prisma.petPocketAsset.create({
    data: {
      twinId,
      kind: "IMAGE",
      label: "AI 形象",
      sourceType: "GENERATED",
      storageKey: `${scope}/stage.png`,
      byteLength: 100,
      mimeType: "image/png",
      sha256: randomUUID().replace(/-/g, "").repeat(2).slice(0, 64),
      metadata: { renderStyle: "POCKET" },
    },
  });
  created.assetIds.push(stage.id);
  stageAssetId = stage.id;

  const posterWithStage = await prisma.petPocketAsset.update({
    where: { id: posterAssetId },
    data: { metadata: { stageAssetId } },
  });
  void posterWithStage;

  const card = await prisma.petCarePostcard.create({
    data: {
      twinId,
      sourceType: "OWNER_UPLOAD",
      sourceRefId: `${scope}-src`,
      title: "测试明信片",
      storyText: "主人上传的日常",
      assetIds: [posterAssetId],
      modelMode: "POCKET",
      modelProvider: "fake",
      profileVersion: 1,
    },
  });
  created.postcardIds.push(card.id);
  postcardId = card.id;

  const sticker = await prisma.petMomentSticker.create({
    data: {
      twinId,
      postcardId,
      title: "测试贴纸",
      code: `${scope}-sticker`,
      posterAssetId,
      exportAssetId: posterAssetId,
      sourceAssetIds: [posterAssetId],
      isAccepted: true,
    },
  });
  created.stickerIds.push(sticker.id);
  stickerId = sticker.id;

  const voice = await prisma.petVoiceClip.create({
    data: {
      twinId,
      postcardId,
      label: "测试原声",
      assetId: posterAssetId,
      sourceAssetId: posterAssetId,
      durationMs: 1200,
      startMs: 0,
    },
  });
  created.voiceIds.push(voice.id);
  voiceId = voice.id;

  await prisma.petPocketTwin.update({ where: { id: twinId }, data: { activeStickerId: stickerId } });
});

afterAll(async () => {
  try {
    for (const s of created.states) {
      await prisma.managedRecordState.deleteMany({ where: { resource: s.resource, recordId: s.recordId } });
    }
    if (created.voiceIds.length) await prisma.petVoiceClip.deleteMany({ where: { id: { in: created.voiceIds } } });
    if (created.stickerIds.length) await prisma.petMomentSticker.deleteMany({ where: { id: { in: created.stickerIds } } });
    if (created.postcardIds.length) await prisma.petCarePostcard.deleteMany({ where: { id: { in: created.postcardIds } } });
    if (created.assetIds.length) await prisma.petPocketAsset.deleteMany({ where: { id: { in: created.assetIds } } });
    if (created.twinIds.length) await prisma.petPocketTwin.deleteMany({ where: { id: { in: created.twinIds } } });
    if (created.petIds.length) await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    if (created.userIds.length) await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
  } catch {
    // cleanup is best-effort and never hides a test failure
  }
});

describe("口袋空间归档门禁：真实数据库集成", () => {
  it("基线：未归档时状态查询返回贴纸与原声", async () => {
    const state = await pocketState(petId, userId);
    expect(state.twin?.activeStickerId).toBe(stickerId);
    expect(state.stickers.map((s) => s.id)).toContain(stickerId);
    expect(state.voices.map((v) => v.id)).toContain(voiceId);
  });

  it("归档贴纸后 pocketState 抑制 activeStickerId", async () => {
    await setState("moments", stickerId, { archivedAt: new Date() });
    try {
      const state = await pocketState(petId, userId);
      expect(state.stickers.map((s) => s.id)).not.toContain(stickerId);
      expect(state.twin?.activeStickerId).toBeNull();
    } finally {
      await clearState("moments", stickerId);
    }
    const restored = await pocketState(petId, userId);
    expect(restored.twin?.activeStickerId).toBe(stickerId);
  });

  it("归档原声后 pocketState 隐藏且 editVoice 拒绝", async () => {
    await setState("voices", voiceId, { archivedAt: new Date() });
    try {
      const state = await pocketState(petId, userId);
      expect(state.voices.map((v) => v.id)).not.toContain(voiceId);
      const rej = await denial(editVoice(petId, userId, voiceId, { label: "改名" }, key("voice")));
      expect(rej).toBeInstanceOf(V5ApiError);
    } finally {
      await clearState("voices", voiceId);
    }
  });

  it("禁用明信片后 pocketState 隐藏且 collectPostcard 拒绝", async () => {
    await prisma.petCarePostcard.update({ where: { id: postcardId }, data: { status: "UNREAD" } });
    await setState("postcards", postcardId, { disabledAt: new Date() });
    try {
      const state = await pocketState(petId, userId);
      expect(state.postcards.map((p) => p.id)).not.toContain(postcardId);
      const rej = await denial(collectPostcard(petId, userId, postcardId, { confirmedVoiceIds: [] }, key("collect")));
      expect(rej).toBeInstanceOf(V5ApiError);
    } finally {
      await clearState("postcards", postcardId);
    }
  });

  it("归档阶段素材后返回卡片不再指向已归档 stageAssetId", async () => {
    await setState("pocket-assets", stageAssetId, { archivedAt: new Date() });
    try {
      const state = await pocketState(petId, userId);
      const poster = state.assets.find((a) => a.id === posterAssetId);
      expect(poster).toBeDefined();
      expect(poster?.stageAssetId).toBeNull();
    } finally {
      await clearState("pocket-assets", stageAssetId);
    }
  });

  it("归档贴纸后 setActiveSticker 拒绝", async () => {
    await setState("moments", stickerId, { archivedAt: new Date() });
    try {
      const rej = await denial(setActiveSticker(petId, userId, stickerId, key("set-active")));
      expect(rej).toBeInstanceOf(V5ApiError);
    } finally {
      await clearState("moments", stickerId);
    }
  });

  it("归档口袋空间后 getTwin 与 initializePocket 均拒绝", async () => {
    await setState("pocket-twins", twinId, { archivedAt: new Date() });
    try {
      const twinRej = await denial(getTwin(petId, userId));
      expect(twinRej).toBeInstanceOf(V5ApiError);
      const initRej = await denial(initializePocket(petId, userId, key("init")));
      expect(initRej).toBeInstanceOf(V5ApiError);
      await expect(pocketState(petId, userId)).rejects.toMatchObject({ code: "POCKET_ARCHIVED", httpStatus: 409 });
    } finally {
      await clearState("pocket-twins", twinId);
    }
    await expect(getTwin(petId, userId)).resolves.toMatchObject({ twin: { id: twinId } });
  });

  it("归档底层素材后直读和导出被拒绝，引用卡片不再提供失效入口", async () => {
    await setState("pocket-assets", posterAssetId, { archivedAt: new Date() });
    try {
      await expect(pocketAssetForOwner(petId, userId, posterAssetId)).rejects.toMatchObject({ code: "ASSET_FORBIDDEN", httpStatus: 409 });
      await expect(stickerForExport(petId, userId, stickerId)).rejects.toMatchObject({ code: "ASSET_FORBIDDEN", httpStatus: 409 });
      const state = await pocketState(petId, userId);
      expect(state.twin?.activeStickerId).toBeNull();
      expect(state.stickers.map((s) => s.id)).not.toContain(stickerId);
      expect(state.voices.map((v) => v.id)).not.toContain(voiceId);
      expect(state.postcards.find((p) => p.id === postcardId)?.assetIds).not.toContain(posterAssetId);
    } finally { await clearState("pocket-assets", posterAssetId); }
  });
});
