import { z } from "zod";
import { chatSchema, emotionSchema } from "./contracts";
import { pocketChat, pocketState } from "./service";

const zoneSchema = z.enum(["head", "chin", "paw"]);
const optionalFields = {
  zone: zoneSchema.optional(),
  message: z.string().trim().max(1500, "留言最多 1500 字").optional(),
  motion: emotionSchema.optional(),
};

export const interactionSchema = z.discriminatedUnion("action", [
  z.object({ ...optionalFields, action: z.literal("pat") }).strict(),
  z.object({ ...optionalFields, action: z.literal("focus_start") }).strict(),
  z.object({ ...optionalFields, action: z.literal("focus_done") }).strict(),
  z.object({ ...optionalFields, action: z.literal("wave") }).strict(),
  z.object({
    ...optionalFields,
    action: z.literal("voice"),
    message: z.string().trim().min(1, "请输入语音留言").max(1500, "留言最多 1500 字"),
  }).strict(),
  z.object({ ...optionalFields, action: z.literal("motion"), motion: emotionSchema }).strict(),
]);

type Interaction = z.infer<typeof interactionSchema>;
type Emotion = z.infer<typeof emotionSchema>;
type PocketState = Awaited<ReturnType<typeof pocketState>>;

type InteractionState = {
  twin: Pick<NonNullable<PocketState["twin"]>, "mode"> | null;
  assets: ReadonlyArray<Pick<PocketState["assets"][number],
    "id" | "kind" | "renderStyle" | "emotion" | "sourceType" | "sourceAssetId">>;
  stickers: ReadonlyArray<Pick<PocketState["stickers"][number], "isAccepted" | "deletedAt" | "motionAssetId">>;
  voices: ReadonlyArray<Pick<PocketState["voices"][number],
    "id" | "isAccepted" | "deletedAt" | "label" | "assetId" | "sourceAssetId"> & { moodTag?: unknown }>;
};

const affectionateSounds = new Set(["purr", "purring", "呼噜", "咕噜", "撒娇"]);

export function selectInteractionAssets(state: InteractionState, emotionCode: Emotion) {
  if (!state.twin) return { motionAssetId: null, voiceClipId: null };

  const assets = new Map(state.assets.map((asset) => [asset.id, asset]));
  const mode = state.twin.mode;
  const motion = state.stickers.find((sticker) => {
    if (!sticker.isAccepted || sticker.deletedAt || !sticker.motionAssetId) return false;
    const asset = assets.get(sticker.motionAssetId);
    return asset?.kind === "MOTION" && asset.renderStyle === mode && asset.emotion === emotionCode;
  });

  const voices = state.voices.filter((voice) => {
    if (!voice.isAccepted || voice.deletedAt || !voice.sourceAssetId) return false;
    const asset = assets.get(voice.assetId);
    return asset?.kind === "AUDIO" && asset.sourceType === "DERIVED" && asset.sourceAssetId === voice.sourceAssetId;
  });
  const preferredVoice = emotionCode === "affectionate"
    ? voices.find((voice) => {
      const moodTag = typeof voice.moodTag === "string" ? voice.moodTag.trim().toLowerCase() : "";
      return affectionateSounds.has(moodTag) || /呼噜|咕噜|撒娇/.test(voice.label);
    })
    : undefined;
  const voice = preferredVoice ?? voices.find((candidate) => candidate.moodTag === emotionCode);

  return { motionAssetId: motion?.motionAssetId ?? null, voiceClipId: voice?.id ?? null };
}

const zoneLabels = { head: "头", chin: "下巴", paw: "前爪" } satisfies Record<z.infer<typeof zoneSchema>, string>;
const motionLabels = {
  calm: "平静",
  affectionate: "亲昵",
  curious: "好奇",
  shy: "害羞",
  sleepy: "困倦",
} satisfies Record<Emotion, string>;

type InteractionChat = z.output<typeof chatSchema> & { emotion?: Emotion };

function interactionChat(input: Interaction): InteractionChat {
  switch (input.action) {
    case "voice":
      return { message: input.message, action: "voice" };
    case "pat":
      return { message: `我轻轻摸了摸数字伙伴的${zoneLabels[input.zone ?? "head"]}。`, action: "pat", emotion: "affectionate" };
    case "focus_start":
      return { message: "我想和数字伙伴一起安静专注一会儿。", action: "chat", emotion: "sleepy" };
    case "focus_done":
      return { message: "我完成了这段专注时间，想和数字伙伴一起休息一下。", action: "focus_done", emotion: "calm" };
    case "wave":
      return { message: "我向数字伙伴挥了挥手。", action: "chat", emotion: "curious" };
    case "motion":
      return { message: `我选择了${motionLabels[input.motion]}的数字陪伴表情。`, action: "chat", emotion: input.motion };
  }
}

const savedMessageSchema = z.object({
  answer: z.string(),
  emotionCode: emotionSchema,
  citedPostcardId: z.string().nullable(),
  modelMode: z.string(),
  modelProvider: z.string().nullable(),
});

export async function interactWithPocket(petId: string, userId: string, input: unknown, key: string) {
  const body = interactionSchema.parse(input);
  const { message, action, emotion } = interactionChat(body);
  const saved = savedMessageSchema.parse(await pocketChat(petId, userId, { message, action }, key));
  const state = await pocketState(petId, userId);
  const emotionCode = emotion ?? saved.emotionCode;

  return {
    answer: saved.answer,
    subtitleText: saved.answer,
    emotionCode,
    ...selectInteractionAssets(state, emotionCode),
    citedMemoryId: saved.citedPostcardId,
    modelMode: saved.modelMode,
    modelProvider: saved.modelProvider,
  };
}
