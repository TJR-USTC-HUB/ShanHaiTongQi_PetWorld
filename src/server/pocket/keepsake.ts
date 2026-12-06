import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { V5ApiError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { runIdempotent } from "@/server/idempotency";
import { inspectAppearance } from "./ai";
import { emotionSchema, sourceCounts } from "./contracts";
import { createCaptureJob, createGenerationJob, getTwin, pocketAssetForOwner, pocketState, processPocketJob, publicJob, retryPocketJob } from "./service";
import { privateFile } from "./storage";

type PocketState = Awaited<ReturnType<typeof pocketState>>;
type Asset = PocketState["assets"][number];
type Dimension = "APPEARANCE" | "MOTION" | "EXPRESSION" | "VOICE";
type DimensionStatus = "READY" | "SOURCE_READY" | "AWAITING_SOURCE";

const rebuildSchema = z.object({ consent: z.literal(true) }).strict();
const childResultSchema = z.object({ postcardId: z.string().optional(), assetId: z.string().optional() });
const motionEmotions = ["calm", "curious", "affectionate", "shy", "sleepy"] as const;
const isOriginal = (asset: Asset) => asset.sourceType === "OWNER_UPLOAD" || asset.sourceType === "SERVICE_EVIDENCE";
const unique = (ids: string[]) => [...new Set(ids)];

export function keepsakeManifest(state: PocketState) {
  const assets = new Map(state.assets.map((asset) => [asset.id, asset]));
  const originals = state.assets.filter(isOriginal);
  const photos = originals.filter((asset) => asset.kind === "IMAGE");
  const videos = originals.filter((asset) => asset.kind === "VIDEO");
  const acceptedOutputs = new Map<string, Asset>();

  for (const sticker of state.stickers) {
    if (sticker.twinId !== state.twin?.id || !sticker.isAccepted || sticker.deletedAt) continue;
    const poster = assets.get(sticker.posterAssetId);
    const stageId = poster?.sourceType === "GENERATED" && typeof poster.stageAssetId === "string" ? poster.stageAssetId : null;
    for (const id of [stageId, sticker.motionAssetId]) {
      if (!id) continue;
      const output = assets.get(id);
      if (!output || output.sourceType !== "GENERATED" || output.renderStyle !== "KEEPSAKE") continue;
      if (output.kind !== "IMAGE" && output.kind !== "MOTION") continue;
      acceptedOutputs.set(id, output);
    }
  }

  const outputs = [...acceptedOutputs.values()];
  const expressions = outputs.filter((asset) => emotionSchema.safeParse(asset.emotion).success);
  const confirmedAudio = new Map<string, Asset>();
  for (const voice of state.voices) {
    if (voice.twinId !== state.twin?.id || !voice.isAccepted || voice.deletedAt || !voice.sourceAssetId) continue;
    const audio = assets.get(voice.assetId);
    if (audio?.kind === "AUDIO" && audio.sourceType === "DERIVED" && audio.sourceAssetId === voice.sourceAssetId) {
      confirmedAudio.set(audio.id, audio);
    }
  }

  function linkedSources(outputs: Asset[]) {
    return outputs.flatMap((output) => {
      const source = output.sourceAssetId ? assets.get(output.sourceAssetId) : undefined;
      return source && isOriginal(source) ? [source] : [];
    });
  }

  function entry(dimension: Dimension, label: string, sources: Asset[], outputs: Asset[], linkedIds: string[] = []) {
    const sourceAssetIds = unique([...sources.map((asset) => asset.id), ...linkedIds]);
    const status: DimensionStatus = outputs.length ? "READY" : sourceAssetIds.length ? "SOURCE_READY" : "AWAITING_SOURCE";
    return {
      dimension, label, status, sourceAssetIds,
      sourceEvidenceIds: unique([...sources, ...outputs].flatMap((asset) => asset.sourceEvidenceIds)),
      assetIds: unique(outputs.map((asset) => asset.id)),
    };
  }

  const audio = [...confirmedAudio.values()];
  return {
    ...sourceCounts(originals),
    voices: audio.length,
    dimensions: [
      entry("APPEARANCE", "外观", photos, outputs.filter((asset) => asset.kind === "IMAGE")),
      entry("MOTION", "动作", videos, outputs.filter((asset) => asset.kind === "MOTION")),
      entry("EXPRESSION", "表情", linkedSources(expressions), expressions),
      entry("VOICE", "声音", linkedSources(audio), audio, audio.flatMap((asset) => asset.sourceAssetId ? [asset.sourceAssetId] : [])),
    ],
  };
}

export async function createKeepsakeRebuild(petId: string, userId: string, input: unknown, key: string) {
  const body = rebuildSchema.parse(input);
  const { twin } = await getTwin(petId, userId);
  if (!twin.keepsakeEnabledAt) throw new V5ApiError("KEEPSAKE_NOT_ENABLED", "请先由主人开启星海时光馆", 409);
  const result = await runIdempotent({ userId, key, route: `pocket:${petId}:keepsake:rebuild`, body, handler: async (tx) => {
    const existing = await tx.petPocketJob.findFirst({ where: { twinId: twin.id, kind: "KEEPSAKE_REBUILD", requestKey: key } });
    const job = existing ?? await tx.petPocketJob.create({ data: { twinId: twin.id, kind: "KEEPSAKE_REBUILD", input: body, requestKey: key } });
    return { statusCode: 202, responseBody: publicJob(job) };
  } });
  return result.responseBody;
}

export async function processKeepsakeRebuild(jobId: string) {
  const startedAt = new Date();
  const claim = await prisma.petPocketJob.updateMany({
    where: { id: jobId, kind: "KEEPSAKE_REBUILD", status: "QUEUED" },
    data: { status: "RUNNING", startedAt, attempts: { increment: 1 }, errorCode: null, finishedAt: null },
  });
  if (!claim.count) return;

  const running = { id: jobId, kind: "KEEPSAKE_REBUILD", status: "RUNNING", startedAt } as const;
  try {
    const job = await prisma.petPocketJob.findUniqueOrThrow({ where: { id: jobId }, include: { twin: { include: { pet: true } } } });
    rebuildSchema.parse(job.input);
    if (!job.twin.keepsakeEnabledAt) throw new V5ApiError("KEEPSAKE_NOT_ENABLED", "请先由主人开启星海时光馆", 409);
    const { id: petId, ownerId } = job.twin.pet;
    const captures: Array<{ orderId: string; jobId: string; postcardId: string }> = [];
    const generated: Array<{ kind: "PORTRAIT" | "MOTION"; emotion: typeof motionEmotions[number]; jobId: string; assetId: string }> = [];
    const failures: Array<{ step: string; target: string; code: string }> = [];

    async function processChild(kind: "CAPTURE" | "PORTRAIT" | "MOTION", target: string, create: (key: string) => Promise<{ id: string }>) {
      const key = `keepsake-${createHash("sha256").update(JSON.stringify([jobId, kind, target])).digest("hex")}`;
      try {
        const existing = await prisma.petPocketJob.findFirst({ where: { twinId: job.twinId, kind, requestKey: key } });
        const child = existing ?? await create(key);
        if (existing?.status === "FAILED") await retryPocketJob(petId, ownerId, existing.id, `retry-${key}`);
        await processPocketJob(child.id);
        const current = await prisma.petPocketJob.findUniqueOrThrow({ where: { id: child.id } });
        const result = childResultSchema.safeParse(current.result);
        if (current.status === "SUCCEEDED" && result.success) {
          const assetId = kind === "CAPTURE" ? result.data.postcardId : result.data.assetId;
          if (assetId) return { jobId: child.id, assetId };
        }
        failures.push({ step: kind, target, code: current.errorCode ?? "KEEPSAKE_CHILD_INCOMPLETE" });
      } catch {
        failures.push({ step: kind, target, code: "KEEPSAKE_CHILD_FAILED" });
      }
      return null;
    }

    const cards = await prisma.petCarePostcard.findMany({ where: { twinId: job.twinId, sourceType: "SERVICE_ORDER" }, select: { sourceRefId: true } });
    const orders = await prisma.order.findMany({
      where: {
        id: { notIn: cards.map((card) => card.sourceRefId) }, ownerId, status: { in: ["COMPLETED", "ARCHIVED"] },
        OR: [{ petId }, { tasksV13: { some: { subjectKey: petId } } }],
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 40, select: { id: true },
    });
    for (const order of orders) {
      // 订单采集只导入证据预览图，原声提取需要带音轨的原视频。
      const capture = await processChild("CAPTURE", order.id, (key) => createCaptureJob(petId, ownerId, {
        orderId: order.id, consent: true, note: "", extractVoice: false, voiceStartMs: 0,
      }, key));
      if (capture) captures.push({ orderId: order.id, jobId: capture.jobId, postcardId: capture.assetId });
    }

    const state = await pocketState(petId, ownerId);
    const manifest = keepsakeManifest(state);
    const photoIds = manifest.dimensions.find((item) => item.dimension === "APPEARANCE")?.sourceAssetIds ?? [];
    if (state.capabilities.vision && !state.twin?.appearancePrompt) {
      for (const id of photoIds.slice(0, 3)) {
        try {
          const { asset, key } = await pocketAssetForOwner(petId, ownerId, id);
          if (asset.kind !== "IMAGE" || (asset.sourceType !== "OWNER_UPLOAD" && asset.sourceType !== "SERVICE_EVIDENCE")) continue;
          const observed = await inspectAppearance(await readFile(privateFile(key)), ownerId);
          if (observed.mode === "real" && observed.description.trim()) {
            await prisma.petPocketTwin.update({ where: { id: job.twinId }, data: { appearancePrompt: observed.description } });
            break;
          }
        } catch {
          failures.push({ step: "APPEARANCE", target: id, code: "KEEPSAKE_APPEARANCE_FAILED" });
        }
      }
    }

    const media = state.capabilities.media;
    if (process.env.AI_MODE !== "fake" && (media?.image || media?.video) && photoIds.length) {
      const sourceCards = await prisma.petCarePostcard.findMany({
        where: { twinId: job.twinId, assetIds: { hasSome: photoIds } }, select: { assetIds: true },
      });
      const cardAssetIds = new Set(sourceCards.flatMap((card) => card.assetIds));
      const sourceAssetId = photoIds.find((id) => cardAssetIds.has(id));
      if (sourceAssetId) {
        async function generate(kind: "PORTRAIT" | "MOTION", emotion: typeof motionEmotions[number], sourceId: string) {
          const output = await processChild(kind, emotion, (key) => createGenerationJob(petId, ownerId, {
            sourceAssetId: sourceId, kind, style: "KEEPSAKE", emotion, consent: true,
          }, key));
          if (output) generated.push({ kind, emotion, ...output });
        }
        if (media.image) await generate("PORTRAIT", "calm", sourceAssetId);
        if (media.video) {
          for (const emotion of motionEmotions) await generate("MOTION", emotion, sourceAssetId);
        }
      }
    }

    const finalManifest = keepsakeManifest(await pocketState(petId, ownerId));
    await prisma.petPocketJob.updateMany({ where: running, data: {
      status: failures.length ? "FAILED" : "SUCCEEDED",
      errorCode: failures.length ? "KEEPSAKE_REBUILD_INCOMPLETE" : null,
      result: { manifest: finalManifest, captures, generated, failures }, finishedAt: new Date(),
    } });
  } catch {
    await prisma.petPocketJob.updateMany({ where: running, data: { status: "FAILED", errorCode: "KEEPSAKE_REBUILD_FAILED", finishedAt: new Date() } });
  }
}
