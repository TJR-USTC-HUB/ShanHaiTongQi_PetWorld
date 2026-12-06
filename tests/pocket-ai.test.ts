import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aiCapabilities, companionReply, generatePostcard, inspectAppearance, parseCompanionOutput } from "@/server/pocket/ai";
import { captureSchema, conciseProfile, sourceCounts } from "@/server/pocket/contracts";
import { privateFile } from "@/server/pocket/storage";

const pet = { name: "栗子", species: "cat", profile: { color: "橘白", homeAddress: "私有地址", phone: "13800138000" } };
const companion = { pet, mode: "POCKET", message: "你好", memories: [], history: [], userId: "pocket-ai-test" };
const blockedFetch = vi.fn(() => { throw new Error("Unexpected outbound request"); });

it("normalizes fenced structured answers and preserves natural model text without inventing citations", () => {
  expect(parseCompanionOutput('```json\n{"answer":"忙完先休息一会儿吧。","emotionCode":"sleepy","citedPostcardId":null}\n```')).toMatchObject({ emotionCode: "sleepy", citedPostcardId: null });
  expect(parseCompanionOutput("忙完先休息一会儿吧，我在这里陪你。" )).toEqual({ answer: "忙完先休息一会儿吧，我在这里陪你。", emotionCode: "calm", citedPostcardId: null });
  expect(() => parseCompanionOutput('{"answer":"unfinished')).toThrow();
  expect(() => parseCompanionOutput('{"answer":34}')).toThrow();
  expect(() => parseCompanionOutput("")).toThrow();
  expect(() => parseCompanionOutput("null")).toThrow();
});

beforeEach(() => {
  vi.stubEnv("AI_MODE", "fake");
  blockedFetch.mockClear();
  vi.stubGlobal("fetch", blockedFetch);
});

afterEach(() => {
  try {
    expect(blockedFetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("uses an explicitly marked local postcard without echoing unsupported facts", async () => {
  const unsupported = "独自吃了七顿饭";
  const result = await generatePostcard(pet, { ownerNote: unsupported }, companion.userId);
  expect(result).toMatchObject({ title: expect.stringContaining(pet.name), mode: "rule", provider: "local" });
  expect(result.story).not.toContain(unsupported);
  expect(await inspectAppearance(Buffer.from("image unavailable"), companion.userId)).toEqual({
    description: "", observedTraits: [], mode: "unavailable",
  });
  expect(aiCapabilities()).toMatchObject({ text: "fake", vision: false, mediaGeneration: false });
});

it("uses mode-specific companion replies with no fabricated memory citation", async () => {
  const memories = [{ id: "real-postcard", storyText: "午后散步" }];
  const chat = await companionReply({ ...companion, memories });
  const letter = await companionReply({ ...companion, memories, mode: "KEEPSAKE", letter: true });
  for (const result of [chat, letter]) {
    expect(result).toMatchObject({ mode: "rule", provider: "local", emotionCode: "calm", citedPostcardId: null });
  }
  expect(letter.answer).not.toEqual(chat.answer);
});

it("prioritizes the local emergency response in keepsake letters", async () => {
  const result = await companionReply({ ...companion, mode: "KEEPSAKE", letter: true, message: "猫咪误食百合抽搐" });
  expect(result).toMatchObject({ mode: "rule", provider: "local", citedPostcardId: null });
  expect(result.answer).toContain("立即联系附近正规宠物医院");
  expect(result.answer).toContain("数字陪伴");
});

it("limits the profile to allowed text and counts only unique originals", () => {
  expect(conciseProfile(pet)).toEqual({ name: "栗子", species: "cat", color: "橘白" });
  expect(sourceCounts([
    { kind: "IMAGE", sourceType: "OWNER_UPLOAD", sha256: "photo" },
    { kind: "IMAGE", sourceType: "SERVICE_EVIDENCE", sha256: "photo" },
    { kind: "IMAGE", sourceType: "GENERATED", sha256: "generated" },
    { kind: "IMAGE", sourceType: "DERIVED", sha256: "derived" },
    { kind: "VIDEO", sourceType: "OWNER_UPLOAD", sha256: "video" },
  ])).toEqual({ photos: 1, videos: 1 });
});

it("requires exactly one explicit source and consent for capture", () => {
  expect(captureSchema.parse({ assetId: "original", consent: true })).toMatchObject({ extractVoice: false, voiceStartMs: 0 });
  for (const input of [
    { consent: true },
    { consent: true, assetId: "original", orderId: "order" },
    { consent: false, assetId: "original" },
    { consent: true, assetId: "original", voiceStartMs: -1 },
  ]) expect(captureSchema.safeParse(input).success).toBe(false);
});

it("blocks resolution outside the private storage root", () => {
  const root = path.join(tmpdir(), "pocket-storage-test");
  vi.stubEnv("STORAGE_LOCAL_DIR", root);
  expect(privateFile("pocket/example.png")).toBe(path.join(root, "pocket", "example.png"));
  for (const key of ["..", "../pocket-storage-test-sibling/file.png", path.join(tmpdir(), "outside.png")]) {
    expect(() => privateFile(key)).toThrow(expect.objectContaining({ code: "INVALID_ASSET_PATH" }));
  }
});
