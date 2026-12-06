import { describe, expect, it, vi } from "vitest";
import { keepsakeManifest } from "../src/server/pocket/keepsake";

vi.mock("@/server/db", () => ({ prisma: {} }));
vi.mock("../src/server/pocket/service", () => ({}));
vi.mock("../src/server/pocket/ai", () => ({}));

type State = Parameters<typeof keepsakeManifest>[0];
type Asset = State["assets"][number];
type Sticker = Pick<State["stickers"][number], "twinId" | "isAccepted" | "deletedAt" | "posterAssetId" | "motionAssetId">;
type Voice = Pick<State["voices"][number], "twinId" | "isAccepted" | "deletedAt" | "assetId" | "sourceAssetId">;

function asset(id: string, fields: Partial<Asset> = {}): Asset {
  return {
    id, kind: "IMAGE", label: "宠物素材", url: `/素材/${id}`, mimeType: "image/webp", durationMs: null,
    sourceType: "OWNER_UPLOAD", sourceRefId: null, sourceOrderId: null, sourceAssetId: null, sourceEvidenceIds: [],
    createdAt: new Date(0), sha256: id, renderStyle: null, emotion: null, stageAssetId: null, observedTraits: [], appearanceMode: null,
    ...fields,
  };
}

function state(assets: Asset[] = [], stickers: Sticker[] = [], voices: Voice[] = []): State {
  return { twin: { id: "twin" }, assets, stickers, voices } as State;
}

function sticker(posterAssetId: string, fields: Partial<Sticker> = {}): Sticker {
  return { twinId: "twin", isAccepted: true, deletedAt: null, posterAssetId, motionAssetId: null, ...fields };
}

describe("星海时光馆素材清单", () => {
  it("空态四维都等待原始素材", () => {
    const manifest = keepsakeManifest(state());
    expect(manifest).toMatchObject({ photos: 0, videos: 0, voices: 0 });
    expect(manifest.dimensions.map(({ dimension, status }) => [dimension, status])).toEqual([
      ["APPEARANCE", "AWAITING_SOURCE"], ["MOTION", "AWAITING_SOURCE"],
      ["EXPRESSION", "AWAITING_SOURCE"], ["VOICE", "AWAITING_SOURCE"],
    ]);
  });

  it("统计真实原件并保留订单证据关联", () => {
    const manifest = keepsakeManifest(state([
      asset("photo", { sourceType: "SERVICE_EVIDENCE", sourceEvidenceIds: ["evidence"] }),
      asset("duplicate", { sha256: "photo" }),
      asset("video", { kind: "VIDEO" }),
      asset("illustration", { sourceType: "GENERATED" }),
    ]));
    expect(manifest).toMatchObject({ photos: 1, videos: 1, voices: 0 });
    expect(manifest.dimensions).toEqual(expect.arrayContaining([
      expect.objectContaining({ dimension: "APPEARANCE", status: "SOURCE_READY", sourceEvidenceIds: ["evidence"], assetIds: [] }),
      expect.objectContaining({ dimension: "MOTION", status: "SOURCE_READY", sourceAssetIds: ["video"], assetIds: [] }),
    ]));
  });

  it("未收藏或来自其他宠物的关联不计入复刻输出", () => {
    const manifest = keepsakeManifest(state([
      asset("photo"),
      asset("motion", { kind: "MOTION", sourceType: "GENERATED", renderStyle: "KEEPSAKE", emotion: "calm", sourceAssetId: "photo" }),
    ], [
      sticker("poster", { isAccepted: false, motionAssetId: "motion" }),
      sticker("other-poster", { twinId: "other-twin", motionAssetId: "motion" }),
    ]));
    expect(manifest.dimensions.every((item) => item.assetIds.length === 0)).toBe(true);
    expect(manifest.dimensions.find((item) => item.dimension === "EXPRESSION")?.status).toBe("AWAITING_SOURCE");
  });

  it("声音只计入已确认且来源匹配的真实派生音频", () => {
    const voice: Voice = { twinId: "twin", isAccepted: true, deletedAt: null, assetId: "audio", sourceAssetId: "video" };
    const manifest = keepsakeManifest(state([
      asset("video", { kind: "VIDEO" }),
      asset("audio", { kind: "AUDIO", sourceType: "DERIVED", sourceAssetId: "video" }),
      asset("pending", { kind: "AUDIO", sourceType: "DERIVED", sourceAssetId: "video" }),
      asset("wrong-source", { kind: "AUDIO", sourceType: "DERIVED", sourceAssetId: "other-video" }),
      asset("generated", { kind: "AUDIO", sourceType: "GENERATED", sourceAssetId: "video" }),
    ], [], [voice, { ...voice, assetId: "pending", isAccepted: false }, { ...voice, assetId: "wrong-source" }, { ...voice, assetId: "generated" }]));
    expect(manifest.voices).toBe(1);
    expect(manifest.dimensions.find((item) => item.dimension === "VOICE")).toMatchObject({
      status: "READY", sourceAssetIds: ["video"], assetIds: ["audio"],
    });
  });

  it("已收藏的星海肖像成为外观输出，只有有效情绪才计入表情", () => {
    const manifest = keepsakeManifest(state([
      asset("photo"),
      asset("keepsake", { sourceType: "GENERATED", renderStyle: "KEEPSAKE", emotion: "calm", sourceAssetId: "photo" }),
      asset("keepsake-without-emotion", { sourceType: "GENERATED", renderStyle: "KEEPSAKE", emotion: { invalid: true }, sourceAssetId: "photo" }),
      asset("pocket", { sourceType: "GENERATED", renderStyle: "POCKET", emotion: "calm", sourceAssetId: "photo" }),
      asset("keepsake-poster", { kind: "STICKER", sourceType: "GENERATED", stageAssetId: "keepsake" }),
      asset("no-emotion-poster", { kind: "STICKER", sourceType: "GENERATED", stageAssetId: "keepsake-without-emotion" }),
      asset("pocket-poster", { kind: "STICKER", sourceType: "GENERATED", stageAssetId: "pocket" }),
    ], [sticker("keepsake-poster"), sticker("no-emotion-poster"), sticker("pocket-poster")]));
    expect(manifest.photos).toBe(1);
    expect(manifest.dimensions).toEqual(expect.arrayContaining([
      expect.objectContaining({ dimension: "APPEARANCE", status: "READY", assetIds: ["keepsake", "keepsake-without-emotion"] }),
      expect.objectContaining({ dimension: "EXPRESSION", status: "READY", sourceAssetIds: ["photo"], assetIds: ["keepsake"] }),
    ]));
  });
});
