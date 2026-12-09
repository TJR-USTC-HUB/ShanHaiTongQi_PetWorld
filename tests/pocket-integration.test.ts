import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET, PATCH, POST } from "@/app/api/pets/[id]/pocket/[[...action]]/route";
import { prisma } from "@/server/db";
import { privateFile } from "@/server/pocket/storage";
import { GET as KEEPSAKE_GET, POST as KEEPSAKE_POST } from "@/app/api/pets/[id]/keepsake/[[...action]]/route";

const context = vi.hoisted(() => ({
  token: undefined as string | undefined,
  pending: [] as Array<() => Promise<void>>,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => name === "petworld_session" && context.token
      ? { name, value: context.token } : undefined,
  }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (callback: () => Promise<void>) => { context.pending.push(callback); },
}));
vi.unmock("@/server/db");
vi.unmock("@/server/auth/session");
vi.unmock("@/lib/auth/guard");

const prefix = `pocket-${randomUUID()}`;
const owner = `${prefix}-owner`;
const other = `${prefix}-other`;
const pet = `${prefix}-pet`;
const littermate = `${prefix}-littermate`;
const foreignPet = `${prefix}-foreign`;
const petIds = [pet, littermate, foreignPet];
const orderId = `${prefix}-order`;
const blockedFetch = vi.fn(() => { throw new Error("Unexpected outbound request"); });
let storage: string | undefined;
let ready = false;

function request(petId: string, endpoint: string, method = "GET", payload?: unknown, key: string = randomUUID()) {
  const headers = new Headers({ "idempotency-key": key });
  let body: BodyInit | undefined;
  if (payload instanceof FormData) {
    body = payload;
  } else if (payload !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(payload);
  }
  const req = new Request(`http://localhost/api/pets/${petId}/pocket/${endpoint}`, { method, headers, body });
  const ctx = { params: Promise.resolve({ id: petId, action: endpoint.split("/").filter(Boolean) }) };
  if (method === "POST") return POST(req, ctx);
  if (method === "PATCH") return PATCH(req, ctx);
  if (method === "DELETE") return DELETE(req, ctx);
  return GET(req, ctx);
}

async function data<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body).toMatchObject({ ok: true, error: null, trace_id: expect.any(String) });
  expect(response.headers.get("x-trace-id")).toBe(body.trace_id);
  return body.data as T;
}

async function denied(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body).toMatchObject({ ok: false, error: { code } });
}

async function cleanup() {
  await prisma.$transaction(async (db) => {
    await db.order.deleteMany({ where: { id: orderId, ownerId: owner } });
    await db.reminder.deleteMany({ where: { petId: { in: petIds } } });
    await db.pet.deleteMany({ where: { id: { in: petIds }, ownerId: { in: [owner, other] } } });
    await db.idempotencyRecord.deleteMany({ where: { userId: { in: [owner, other] } } });
    await db.session.deleteMany({ where: { userId: { in: [owner, other] } } });
    await db.user.deleteMany({ where: { id: { in: [owner, other] } } });
  });
}

describe("Pocket API and PostgreSQL", () => {
  beforeAll(async () => {
    // 这个用例要真实 PostgreSQL（不是 mock 的 prisma）：检查 prisma 实际连接的那条 URL，
    // 不写死某个库名——`pnpm test` 已经把 DATABASE_URL 指到隔离测试库并跑完迁移。
    const url = new URL(process.env.DATABASE_URL ?? "file:///missing-test-database");
    if (process.env.VITEST !== "true" || !["postgresql:", "postgres:"].includes(url.protocol)
      || !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("Pocket integration tests require a local PostgreSQL DATABASE_URL and VITEST=true");
    }
    await prisma.$connect();
    ready = true;
    await prisma.$transaction(async (db) => {
      for (const id of [owner, other]) {
        await db.user.create({ data: { id, displayName: id } });
        await db.session.create({ data: {
          userId: id, tokenHash: createHash("sha256").update(id).digest("hex"),
          expiresAt: new Date(Date.now() + 3_600_000),
        } });
      }
      await db.pet.createMany({ data: petIds.map((id) => ({
        id, ownerId: id === foreignPet ? other : owner, slug: id, name: "口袋测试猫", species: "cat",
        profileVersion: 3, profile: {}, publicPrefs: {},
      })) });
    });
  });

  beforeEach(async () => {
    context.token = owner;
    // 本用例验的是口袋接口与真实库的约定，不验模型：固定规则模式，
    // 不依赖外部 AI_MODE 设置，也让下面的 fetch 断言保持有效。
    vi.stubEnv("AI_MODE", "fake");
    storage = await mkdtemp(path.join(tmpdir(), "petworld-pocket-"));
    vi.stubEnv("STORAGE_LOCAL_DIR", storage);
    blockedFetch.mockClear();
    vi.stubGlobal("fetch", blockedFetch);
  });

  afterEach(async () => {
    try {
      await Promise.all(context.pending.splice(0).map((callback) => callback()));
      expect(blockedFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (storage) await rm(storage, { recursive: true, force: true });
      storage = undefined;
    }
  });

  afterAll(async () => {
    if (!ready) return;
    try {
      await cleanup();
    } finally {
      await prisma.$disconnect();
    }
  });

  it("initializes once per pet and denies other owners and client identity overrides", async () => {
    const key = `${prefix}-init`;
    expect(await data(await request(pet, ""))).toMatchObject({ initialized: false, assets: [] });
    await denied(await request(pet, "init", "POST", { ownerId: other }), 400, "IDENTITY_FIELD_FORBIDDEN");
    const first = await data<{ twinId: string }>(await request(pet, "init", "POST", {}, key));
    expect(await data(await request(pet, "init", "POST", {}, key))).toEqual(first);
    await denied(await request(littermate, "init", "POST", {}, key), 409, "IDEMPOTENCY_KEY_REUSED");
    const sibling = await data<{ twinId: string }>(await request(littermate, "init", "POST", {}));
    expect(sibling.twinId).not.toBe(first.twinId);
    expect(await prisma.petPocketTwin.count({ where: { petId: { in: [pet, littermate] } } })).toBe(2);
    await denied(await request(foreignPet, ""), 403, "PET_FORBIDDEN");
    context.token = other;
    await denied(await request(pet, ""), 403, "PET_FORBIDDEN");
    await denied(await request(pet, "export"), 403, "PET_FORBIDDEN");
    context.token = undefined;
    expect((await request(pet, "")).status).toBe(401);
  });

  it("persists one async capture and enforces asset, collection, voice and sticker ownership", async () => {
    await data(await request(pet, "init", "POST", {}));
    await data(await request(littermate, "init", "POST", {}));
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#a0b6ad" } }).png().toBuffer();
    const upload = new FormData();
    upload.set("file", new File([new Uint8Array(bytes)], "moment.png", { type: "image/png" }));
    const uploadKey = `${prefix}-upload`;
    const original = await data<{ asset: { id: string; sha256: string } }>(await request(pet, "upload", "POST", upload, uploadKey), 201);
    expect(await data(await request(pet, "upload", "POST", upload, uploadKey), 201)).toEqual(original);
    expect(original.asset.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const changed = new FormData();
    changed.set("file", new File(["different"], "moment.png", { type: "image/png" }));
    await denied(await request(pet, "upload", "POST", changed, uploadKey), 409, "IDEMPOTENCY_KEY_REUSED");

    const { id: assetId } = original.asset;
    const asset = await prisma.petPocketAsset.findUniqueOrThrow({ where: { id: assetId } });
    expect(await readFile(privateFile(asset.storageKey))).toEqual(bytes);
    expect(JSON.stringify(original)).not.toContain(asset.storageKey);
    const preview = await request(pet, `assets/${assetId}`);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("image/webp");
    expect(preview.headers.get("cache-control")).toBe("private, no-store");
    await denied(await request(littermate, `assets/${assetId}`), 403, "ASSET_FORBIDDEN");
    await denied(await request(littermate, "capture", "POST", { assetId, consent: true }), 403, "ASSET_FORBIDDEN");
    await denied(await request(pet, "capture", "POST", { assetId, consent: false }), 400, "VALIDATION_ERROR");

    const capture = { assetId, consent: true, note: "午后片刻" };
    const key = `${prefix}-capture`;
    const job = await data<{ id: string; status: string }>(await request(pet, "capture", "POST", capture, key), 202);
    expect(job.status).toBe("QUEUED");
    expect(await data(await request(pet, "capture", "POST", capture, key), 202)).toEqual(job);
    await denied(await request(pet, "capture", "POST", { ...capture, note: "内容改变" }, key), 409, "IDEMPOTENCY_KEY_REUSED");
    expect(await prisma.petCarePostcard.count({ where: { twinId: asset.twinId } })).toBe(0);
    expect(context.pending).toHaveLength(2);
    await Promise.all(context.pending.splice(0).map((callback) => callback()));
    await denied(await request(littermate, `jobs/${job.id}`), 404, "JOB_NOT_FOUND");
    const completed = await data<{ result: { postcardId: string } }>(await request(pet, `jobs/${job.id}`));
    expect(completed).toMatchObject({ status: "SUCCEEDED", attempts: 1, result: { modelMode: "rule", voiceCandidate: false } });
    const retryFixture = await prisma.petPocketJob.create({ data: {
      twinId: asset.twinId, kind: "CAPTURE", input: capture, requestKey: `${prefix}-failed-capture`,
      status: "FAILED", errorCode: "CAPTURE_FAILED", attempts: 1, finishedAt: new Date(),
    } });
    const retryPath = `jobs/${retryFixture.id}/retry`;
    const retryKey = `${prefix}-retry`;
    const queued = await data(await request(pet, retryPath, "POST", {}, retryKey), 202);
    expect(queued).toMatchObject({ id: retryFixture.id, status: "QUEUED", errorCode: null });
    await Promise.all(context.pending.splice(0).map((callback) => callback()));
    expect(await data(await request(pet, `jobs/${retryFixture.id}`))).toMatchObject({
      status: "SUCCEEDED", attempts: 2, result: { postcardId: completed.result.postcardId },
    });
    expect(await data(await request(pet, retryPath, "POST", {}, retryKey), 202)).toEqual(queued);
    await denied(await request(pet, retryPath, "POST", {}), 409, "JOB_STATE_CONFLICT");
    const card = await prisma.petCarePostcard.findUniqueOrThrow({
      where: { id: completed.result.postcardId }, include: { stickers: true },
    });
    expect(card).toMatchObject({ sourceRefId: assetId, assetIds: [assetId], modelProvider: "local", status: "UNREAD", profileVersion: 3 });
    expect(card.stickers).toHaveLength(1);
    vi.stubEnv("CREDIT_MEDIA_API_KEY", "fake-key-never-send");
    await denied(await request(pet, "generation", "POST", { sourceAssetId: assetId, kind: "PORTRAIT", style: "POCKET", consent: true }), 503, "MEDIA_NOT_CONFIGURED");
    expect(await prisma.petPocketJob.count({ where: { twinId: asset.twinId, kind: "PORTRAIT" } })).toBe(0);
    const [sticker] = card.stickers;
    expect(sticker).toMatchObject({ isAccepted: false, sourceAssetIds: [assetId] });

    // Start at the moderation boundary with one unconfirmed audio candidate.
    const voiceAsset = await prisma.petPocketAsset.create({ data: {
      id: `${prefix}-audio`, twinId: asset.twinId, kind: "AUDIO", label: "试听",
      storageKey: `pocket/${prefix}/candidate.wav`, sha256: asset.sha256,
      mimeType: "audio/wav", byteLength: 10, sourceType: "DERIVED", sourceAssetId: asset.id,
    } });
    const voice = await prisma.petVoiceClip.create({ data: {
      id: `${prefix}-voice`, twinId: asset.twinId, postcardId: card.id, label: "试听",
      assetId: voiceAsset.id, sourceAssetId: asset.id, durationMs: 2000,
    } });
    const save = `postcards/${card.id}/collect`;
    const activate = `stickers/${sticker.id}/set-active`;
    const download = `stickers/${sticker.id}/export`;
    await denied(await request(pet, activate, "PATCH", {}), 403, "STICKER_FORBIDDEN");
    await denied(await request(pet, download), 403, "STICKER_FORBIDDEN");
    await denied(await request(littermate, save, "POST", {}), 404, "POSTCARD_NOT_FOUND");
    await denied(await request(pet, save, "POST", { confirmedVoiceIds: [`${prefix}-unknown`] }), 403, "VOICE_FORBIDDEN");
    await data(await request(pet, save, "POST", {}));
    expect(await prisma.petVoiceClip.findUniqueOrThrow({ where: { id: voice.id } })).toMatchObject({ isAccepted: false, confirmedAt: null });
    const collectKey = `${prefix}-confirm`;
    const confirmed = { confirmedVoiceIds: [voice.id] };
    const collected = await data(await request(pet, save, "POST", confirmed, collectKey));
    expect(await data(await request(pet, save, "POST", confirmed, collectKey))).toEqual(collected);
    await denied(await request(pet, save, "POST", {}, collectKey), 409, "IDEMPOTENCY_KEY_REUSED");
    expect(await prisma.petVoiceClip.findUniqueOrThrow({ where: { id: voice.id } })).toMatchObject({ isAccepted: true, confirmedAt: expect.any(Date) });
    expect(await prisma.petCarePostcard.findUniqueOrThrow({ where: { id: card.id } })).toMatchObject({ status: "COLLECTED", collectedAt: expect.any(Date) });
    await denied(await request(littermate, activate, "PATCH", {}), 403, "STICKER_FORBIDDEN");
    await denied(await request(littermate, download), 403, "STICKER_FORBIDDEN");
    expect(await data(await request(pet, activate, "PATCH", {}))).toEqual({ activeStickerId: sticker.id });
    expect(await prisma.petPocketTwin.findUniqueOrThrow({ where: { petId: pet } })).toMatchObject({ activeStickerId: sticker.id });
    const exported = await request(pet, download);
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toContain("attachment");
    expect(await sharp(Buffer.from(await exported.arrayBuffer())).metadata()).toMatchObject({ format: "png", width: 320, height: 340 });
    const scrapbook = await request(pet, "export");
    expect(scrapbook.headers.get("cache-control")).toBe("private, no-store");
    expect(await scrapbook.json()).toMatchObject({ stats: { photos: 1, stickers: 1, voices: 1, unread: 0 } });
    const removeKey = `${prefix}-voice-delete`;
    const removed = await data(await request(pet, `voices/${voice.id}`, "DELETE", undefined, removeKey));
    expect(await data(await request(pet, `voices/${voice.id}`, "DELETE", undefined, removeKey))).toEqual(removed);
    expect(await prisma.petVoiceClip.findUniqueOrThrow({ where: { id: voice.id } })).toMatchObject({ deletedAt: expect.any(Date) });
    context.token = other;
    await denied(await request(pet, download), 403, "PET_FORBIDDEN");
  });

  it("requires keepsake confirmation, blocks active care and pauses only the selected pet's pending reminders", async () => {
    await data(await request(pet, "init", "POST", {}));
    const reminders = await Promise.all([pet, littermate].map((petId) => prisma.reminder.create({
      data: { petId, title: prefix, dueAt: new Date() },
    })));
    await prisma.order.create({ data: {
      id: orderId, source: "PLATFORM_MATCHED", ownerId: owner, petId: pet, status: "CONFIRMED",
    } });
    try {
      await denied(await request(pet, "mode", "PATCH", { mode: "KEEPSAKE" }), 409, "OWNER_CONFIRMATION_REQUIRED");
      await denied(await request(pet, "mode", "PATCH", { mode: "KEEPSAKE", confirmed: true }), 409, "ACTIVE_ORDER_EXISTS");
      expect(await prisma.petPocketTwin.findUniqueOrThrow({ where: { petId: pet } })).toMatchObject({
        mode: "POCKET", keepsakeEnabledAt: null, remindersMuted: false,
      });
      expect(await prisma.reminder.findUniqueOrThrow({ where: { id: reminders[0].id } })).toMatchObject({ status: "pending" });
      await prisma.order.update({ where: { id: orderId }, data: { status: "COMPLETED" } });
      const key = `${prefix}-mode`;
      const input = { mode: "KEEPSAKE", confirmed: true };
      expect(await data(await request(pet, "mode", "PATCH", input, key))).toEqual({ mode: "KEEPSAKE", remindersMuted: true });
      const enabled = await prisma.petPocketTwin.findUniqueOrThrow({ where: { petId: pet } });
      expect(enabled.keepsakeEnabledAt).toBeInstanceOf(Date);
      await data(await request(pet, "mode", "PATCH", input, key));
      expect(await prisma.petPocketTwin.findUniqueOrThrow({ where: { petId: pet } })).toMatchObject({ keepsakeEnabledAt: enabled.keepsakeEnabledAt });
      const persisted = await prisma.reminder.findMany({ where: { id: { in: reminders.map(({ id }) => id) } } });
      expect(persisted).toEqual(expect.arrayContaining([
        expect.objectContaining({ petId: pet, status: "paused" }),
        expect.objectContaining({ petId: littermate, status: "pending" }),
      ]));
    } finally {
      await prisma.order.deleteMany({ where: { id: orderId, ownerId: owner } });
    }
  });

  it("stores chats and letters once with honest model mode and keeps the collections apart", async () => {
    const { twinId } = await data<{ twinId: string }>(await request(littermate, "init", "POST", {}));
    const letter = { content: "我还记得一起晒太阳。" };
    await denied(await request(littermate, "letters", "POST", letter), 409, "KEEPSAKE_NOT_ENABLED");
    const key = `${prefix}-chat`;
    const chat = { message: "今天想一起休息。" };
    const sent = await data<{ id: string }>(await request(littermate, "chat", "POST", chat, key));
    expect(await data(await request(littermate, "chat", "POST", chat, key))).toEqual(sent);
    await denied(await request(littermate, "chat", "POST", { message: "新的内容" }, key), 409, "IDEMPOTENCY_KEY_REUSED");
    await denied(await request(littermate, "chat", "POST", { ...chat, action: "pat" }, key), 409, "IDEMPOTENCY_KEY_REUSED");
    expect(await prisma.petPocketMessage.findUniqueOrThrow({ where: { id: sent.id } })).toMatchObject({
      twinId, userContent: chat.message, modelMode: "rule", modelProvider: "local", citedPostcardId: null,
    });
    expect(await prisma.petPocketMessage.count({ where: { twinId } })).toBe(1);

    await data(await request(littermate, "mode", "PATCH", { mode: "KEEPSAKE", confirmed: true }));
    const letterKey = `${prefix}-letter`;
    const mailed = await data<{ id: string }>(await request(littermate, "letters", "POST", letter, letterKey));
    expect(await data(await request(littermate, "letters", "POST", letter, letterKey))).toEqual(mailed);
    await denied(await request(littermate, "letters", "POST", { content: "另一封信" }, letterKey), 409, "IDEMPOTENCY_KEY_REUSED");
    expect(await prisma.petKeepsakeLetter.findUniqueOrThrow({ where: { id: mailed.id } })).toMatchObject({
      twinId, ownerContent: letter.content, replyContent: expect.any(String), modelMode: "rule", modelProvider: "local",
    });
    expect(await data(await request(littermate, "letters"))).toMatchObject({ letters: [mailed] });
    expect(await data(await request(pet, "letters"))).toEqual({ letters: [] });
  });

  it("persists one keepsake rebuild, rejects other owners, and returns only owned interaction assets", async () => {
    const invoke = (id: string, action = "", body?: unknown, key: string = randomUUID()) => {
      const req = new Request(`http://localhost/api/pets/${id}/keepsake/${action}`, body === undefined ? undefined : {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body),
      });
      const ctx = { params: Promise.resolve({ id, action: action ? [action] : [] }) };
      return body === undefined ? KEEPSAKE_GET(req, ctx) : KEEPSAKE_POST(req, ctx);
    };
    await data(await request(littermate, "init", "POST", {}));
    await data(await request(littermate, "mode", "PATCH", { mode: "KEEPSAKE", confirmed: true }));
    const key = `${prefix}-rebuild`;
    const queued = await data<{ id: string; status: string }>(await invoke(littermate, "rebuild", { consent: true }, key), 202);
    expect(await data(await invoke(littermate, "rebuild", { consent: true }, key), 202)).toEqual(queued);
    await Promise.all(context.pending.splice(0).map((callback) => callback()));
    const job = await prisma.petPocketJob.findUniqueOrThrow({ where: { id: queued.id } });
    expect(job).toMatchObject({ status: "SUCCEEDED", attempts: 1 });
    const manifest = await data<{ photos: number; videos: number; voices: number; dimensions: Array<{ status: string }> }>(await invoke(littermate));
    expect(manifest).toMatchObject({ photos: 0, videos: 0, voices: 0 });
    expect(manifest.dimensions).toHaveLength(4);
    expect(manifest.dimensions.every((dimension) => dimension.status === "AWAITING_SOURCE")).toBe(true);
    const interactionKey = `${prefix}-interaction`;
    const interaction = await data(await invoke(littermate, "voice-interact", { action: "pat", zone: "chin" }, interactionKey));
    expect(interaction).toMatchObject({ emotionCode: "affectionate", motionAssetId: null, voiceClipId: null, modelMode: "rule" });
    expect(await data(await invoke(littermate, "voice-interact", { action: "pat", zone: "chin" }, interactionKey))).toEqual(interaction);
    await denied(await invoke(littermate, "voice-interact", { action: "pat", ownerId: other }), 400, "IDENTITY_FIELD_FORBIDDEN");
    context.token = other;
    await denied(await invoke(littermate), 403, "PET_FORBIDDEN");
    await denied(await invoke(littermate, "rebuild", { consent: true }), 403, "PET_FORBIDDEN");
    context.token = undefined;
    expect((await invoke(littermate)).status).toBe(401);
  });
});
