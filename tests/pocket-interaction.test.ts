import { expect, it, vi } from "vitest";
import { interactionSchema, selectInteractionAssets } from "@/server/pocket/interaction";

vi.mock("@/server/pocket/service", () => ({ pocketChat: vi.fn(), pocketState: vi.fn() }));

it("拒绝客户端提供身份和素材标识", () => {
  for (const field of ["actorId", "petId", "userId", "assetId", "motionAssetId", "voiceClipId"]) {
    expect(interactionSchema.safeParse({ action: "pat", [field]: "客户端标识" }).success).toBe(false);
  }
});

it("校验触摸部位、语音留言和动作情绪", () => {
  expect(interactionSchema.parse({ action: "pat", zone: "chin" })).toEqual({ action: "pat", zone: "chin" });
  expect(interactionSchema.parse({ action: "voice", message: "  你好  " })).toEqual({ action: "voice", message: "你好" });
  expect(interactionSchema.parse({ action: "motion", motion: "shy" })).toEqual({ action: "motion", motion: "shy" });
  expect(interactionSchema.safeParse({ action: "voice", message: "你".repeat(1500) }).success).toBe(true);
  for (const input of [
    { action: "pat", zone: "tail" },
    { action: "voice" },
    { action: "voice", message: "  " },
    { action: "voice", message: "你".repeat(1501) },
    { action: "motion" },
    { action: "motion", motion: "excited" },
  ]) expect(interactionSchema.safeParse(input).success).toBe(false);
});

type State = Parameters<typeof selectInteractionAssets>[0];

function motionAsset(id: string, renderStyle: "POCKET" | "KEEPSAKE", emotion: string): State["assets"][number] {
  return { id, kind: "MOTION", sourceType: "GENERATED", sourceAssetId: "原始影像", renderStyle, emotion };
}

function sticker(motionAssetId: string, isAccepted = true): State["stickers"][number] {
  return { motionAssetId, isAccepted, deletedAt: null };
}

function originalVoice(id: string, moodTag: string, label: string, isAccepted = true) {
  const sourceAssetId = "原始影像";
  const asset: State["assets"][number] = {
    id: `音频-${id}`, kind: "AUDIO", sourceType: "DERIVED", sourceAssetId, renderStyle: null, emotion: null,
  };
  const clip: State["voices"][number] = {
    id, assetId: asset.id, sourceAssetId, moodTag, label, isAccepted, deletedAt: null,
  };
  return { asset, clip };
}

it("按当前模式和情绪选择已收藏动态", () => {
  const state: State = {
    twin: { mode: "POCKET" },
    assets: [
      motionAsset("未收藏的动态", "POCKET", "affectionate"),
      motionAsset("平静动态", "POCKET", "calm"),
      motionAsset("时光馆动态", "KEEPSAKE", "affectionate"),
      motionAsset("口袋动态", "POCKET", "affectionate"),
    ],
    stickers: [
      sticker("未收藏的动态", false), sticker("平静动态"), sticker("时光馆动态"), sticker("口袋动态"),
    ],
    voices: [],
  };
  expect(selectInteractionAssets(state, "affectionate")).toEqual({ motionAssetId: "口袋动态", voiceClipId: null });
  expect(selectInteractionAssets({ ...state, twin: { mode: "KEEPSAKE" } }, "affectionate")).toEqual({
    motionAssetId: "时光馆动态", voiceClipId: null,
  });
  expect(selectInteractionAssets({ ...state, stickers: state.stickers.slice(0, 3) }, "affectionate")).toEqual({
    motionAssetId: null, voiceClipId: null,
  });
  expect(selectInteractionAssets(state, "sleepy")).toEqual({ motionAssetId: null, voiceClipId: null });
});

it("亲昵互动优先使用已收藏的呼噜原声，其他情绪使用匹配标签", () => {
  const affectionate = originalVoice("亲昵原声", "affectionate", "原声片段");
  const unaccepted = originalVoice("未收藏原声", "purr", "呼噜", false);
  const purr = originalVoice("呼噜原声", "purr", "轻轻打呼噜");
  const curious = originalVoice("好奇原声", "curious", "原声片段");
  const clips = [affectionate, unaccepted, purr, curious];
  const state: State = {
    twin: { mode: "POCKET" },
    assets: clips.map(({ asset }) => asset),
    stickers: [],
    voices: clips.map(({ clip }) => clip),
  };
  expect(selectInteractionAssets(state, "affectionate")).toEqual({ motionAssetId: null, voiceClipId: "呼噜原声" });
  expect(selectInteractionAssets(state, "curious")).toEqual({ motionAssetId: null, voiceClipId: "好奇原声" });
  expect(selectInteractionAssets(state, "shy")).toEqual({ motionAssetId: null, voiceClipId: null });
});

it("原声素材缺失或来源不符时返回空值", () => {
  const { asset, clip } = originalVoice("原声", "calm", "安静时的原声");
  const state: State = { twin: { mode: "POCKET" }, assets: [], stickers: [], voices: [clip] };
  expect(selectInteractionAssets(state, "calm")).toEqual({ motionAssetId: null, voiceClipId: null });
  expect(selectInteractionAssets({ ...state, assets: [{ ...asset, sourceType: "GENERATED" }] }, "calm")).toEqual({
    motionAssetId: null, voiceClipId: null,
  });
  expect(selectInteractionAssets({ ...state, assets: [{ ...asset, sourceAssetId: "另一段影像" }] }, "calm")).toEqual({
    motionAssetId: null, voiceClipId: null,
  });
});
