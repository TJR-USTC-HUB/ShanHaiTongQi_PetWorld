import { z } from "zod";

export const modeSchema = z.object({ mode: z.enum(["POCKET", "KEEPSAKE"]), confirmed: z.boolean().optional() }).strict();
export const captureSchema = z.object({
  orderId: z.string().min(1).max(100).optional(),
  assetId: z.string().min(1).max(100).optional(),
  note: z.string().trim().max(600).default(""),
  consent: z.literal(true),
  extractVoice: z.boolean().default(false),
  voiceStartMs: z.number().int().min(0).max(15000).default(0),
}).strict().refine((v) => Boolean(v.orderId) !== Boolean(v.assetId), "请选择一个订单或一份上传素材");
export const chatSchema = z.object({ message: z.string().trim().min(1).max(1500), action: z.enum(["chat", "voice", "pat", "focus_done"]).default("chat") }).strict();
export const letterSchema = z.object({ content: z.string().trim().min(1).max(3000) }).strict();
export const collectSchema = z.object({ confirmedVoiceIds: z.array(z.string().min(1)).max(12).default([]) }).strict();
export const voiceEditSchema = z.object({ label: z.string().trim().min(1).max(50) }).strict();
export const emotionSchema = z.enum(["calm", "affectionate", "curious", "shy", "sleepy"]);
export const postcardAiSchema = z.object({ title: z.string().trim().min(1).max(30), story: z.string().trim().min(1).max(300) });
export const chatAiSchema = z.object({ answer: z.string().trim().min(1).max(1000), emotionCode: emotionSchema, citedPostcardId: z.string().nullable().optional() });
export const appearanceSchema = z.object({ description: z.string().trim().max(1000), observedTraits: z.array(z.string().max(100)).max(10) });
export const generationSchema = z.object({
  sourceAssetId: z.string().min(1).max(100),
  kind: z.enum(["PORTRAIT", "MOTION"]),
  style: z.enum(["POCKET", "KEEPSAKE"]),
  emotion: emotionSchema.default("calm"),
  consent: z.literal(true),
}).strict();

/** Only source-backed facts belong in generated stories. */
export function conciseProfile(pet: { name: string; species: string; profile: unknown }) {
  const profile = pet.profile && typeof pet.profile === "object" && !Array.isArray(pet.profile) ? pet.profile as Record<string, unknown> : {};
  return {
    name: pet.name.slice(0, 40), species: pet.species.slice(0, 40),
    ...Object.fromEntries(["color", "personality", "diet", "taboos", "careNotes"].flatMap((key) =>
      typeof profile[key] === "string" ? [[key, (profile[key] as string).slice(0, 500)]] : [])),
  };
}

export function sourceCounts(assets: Array<{ kind: string; sourceType: string; sha256: string }>) {
  const originals = assets.filter((asset) => asset.sourceType !== "GENERATED" && asset.sourceType !== "DERIVED");
  const unique = [...new Map(originals.map((asset) => [asset.sha256, asset])).values()];
  return { photos: unique.filter((a) => a.kind === "IMAGE").length, videos: unique.filter((a) => a.kind === "VIDEO").length };
}
