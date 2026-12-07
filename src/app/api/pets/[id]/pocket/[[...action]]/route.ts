import { readFile } from "node:fs/promises";
import { after, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { assertNoIdentityOverride, assertOwner, requireCurrentUser, V5ApiError, v5JsonError, v5JsonOk } from "@/lib/auth/guard";
import { collectPostcard, createCaptureJob, createGenerationJob, editVoice, initializePocket, jobForOwner, pocketAssetForOwner, pocketChat, pocketState, processPocketJob, publicJob, requireRequestKey, retryPocketJob, setActiveSticker, stickerForExport, switchPocketMode, uploadPocketAsset } from "@/server/pocket/service";
import { MAX_POCKET_BYTES, privateFile } from "@/server/pocket/storage";
import { prisma } from "@/server/db";
import { interactWithPocket } from "@/server/pocket/interaction";
import { pocketStream } from "@/server/pocket/stream";
import { processKeepsakeRebuild } from "@/server/pocket/keepsake";
import { changePocketScene, POCKET_PRESET_SCENES } from "@/server/pocket/scenes";
import { jsonRecord } from "@/server/pet-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; action?: string[] }> };

async function fileResponse(request: Request, key: string, mimeType: string, downloadName?: string) {
  const bytes = await readFile(privateFile(key));
  const headers = new Headers({ "content-type": mimeType, "cache-control": "private, no-store", "accept-ranges": "bytes", "x-content-type-options": "nosniff" });
  if (downloadName) headers.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { "content-range": `bytes */${bytes.length}` } });
    const start = match[1] ? Number(match[1]) : Math.max(0, bytes.length - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= bytes.length) return new Response(null, { status: 416, headers: { "content-range": `bytes */${bytes.length}` } });
    headers.set("content-range", `bytes ${start}-${end}/${bytes.length}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(bytes.subarray(start, end + 1), { status: 206, headers });
  }
  headers.set("content-length", String(bytes.length));
  return new Response(bytes, { headers });
}

export async function GET(request: Request, context: Context) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, action = [] } = await context.params;
    if (!action.length) {
      const pet = await assertOwner(id, user.id);
      const prefs = jsonRecord(pet.publicPrefs);
      return v5JsonOk({ ...await pocketState(id, user.id), activeSceneUrl: prefs.pocketSceneUrl ?? null, activeSceneLabel: prefs.pocketSceneLabel ?? null, presetScenes: POCKET_PRESET_SCENES }, traceId);
    }
    if (action[0] === "jobs" && action.length === 2) return v5JsonOk(await jobForOwner(id, user.id, action[1]), traceId);
    if (action[0] === "assets" && action.length === 2) {
      const result = await pocketAssetForOwner(id, user.id, action[1]);
      return fileResponse(request, result.key, result.mimeType, new URL(request.url).searchParams.has("download") ? result.asset.label : undefined);
    }
    if (action[0] === "stickers" && action[2] === "export" && action.length === 3) {
      const result = await stickerForExport(id, user.id, action[1]);
      const extension = result.mimeType === "image/gif" ? "gif" : result.mimeType === "image/webp" ? "webp" : "png";
      return fileResponse(request, result.key, result.mimeType, `${result.sticker.title}.${extension}`);
    }
    if (["letters", "export"].includes(action[0]) && action.length === 1) {
      const state = await pocketState(id, user.id);
      if (action[0] === "letters") return v5JsonOk({ letters: state.letters }, traceId);
      const pet = await assertOwner(id, user.id);
      return NextResponse.json({ ...state, profile: { name: pet.name, species: pet.species, birthApprox: pet.birthApprox, details: pet.profile } }, { headers: { "cache-control": "private, no-store", "content-disposition": `attachment; filename="pet-${id}-scrapbook.json"` } });
    }
    throw new V5ApiError("NOT_FOUND", "功能入口不存在", 404);
  } catch (error) { return v5JsonError(error, traceId); }
}

async function mutate(request: Request, context: Context) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, action = [] } = await context.params;
    const key = requireRequestKey(request);
    if (action[0] === "scene" && action.length === 1 && request.method === "POST") return v5JsonOk(await changePocketScene(request, id, user.id, key), traceId);
    if (action[0] === "upload" && action.length === 1 && request.method === "POST") {
      const length = Number(request.headers.get("content-length") || 0);
      if (length > MAX_POCKET_BYTES + 1024 * 1024) throw new V5ApiError("FILE_TOO_LARGE", "文件不能超过 40MB", 413);
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File) || file.size > MAX_POCKET_BYTES) throw new V5ApiError("INVALID_FILE", "请选择一份不超过 40MB 的照片或视频", 400);
      if ([...form.keys()].some((name) => name !== "file")) throw new V5ApiError("INVALID_INPUT", "上传内容含不支持的字段", 400);
      return v5JsonOk(await uploadPocketAsset(id, user.id, file, key), traceId, 201);
    }
    const body: unknown = request.method === "DELETE" ? {} : await request.json();
    assertNoIdentityOverride(body);
    if (action[0] === "init" && action.length === 1 && request.method === "POST") return v5JsonOk(await initializePocket(id, user.id, key), traceId);
    if (action[0] === "capture" && action.length === 1 && request.method === "POST") {
      const job = await createCaptureJob(id, user.id, body, key);
      after(() => processPocketJob(job.id));
      return v5JsonOk(job, traceId, 202);
    }
    if (action[0] === "generation" && action.length === 1 && request.method === "POST") {
      const job = await createGenerationJob(id, user.id, body, key);
      after(() => processPocketJob(job.id));
      return v5JsonOk(job, traceId, 202);
    }
    if (action[0] === "jobs" && action[2] === "retry" && action.length === 3 && request.method === "POST") {
      const job = await retryPocketJob(id, user.id, action[1], key);
      after(() => job.kind === "KEEPSAKE_REBUILD" ? processKeepsakeRebuild(job.id) : processPocketJob(job.id));
      return v5JsonOk(job, traceId, 202);
    }
    if (action[0] === "postcards" && action[2] === "collect" && action.length === 3 && request.method === "POST") return v5JsonOk(await collectPostcard(id, user.id, action[1], body, key), traceId);
    if (action[0] === "stickers" && action[2] === "set-active" && action.length === 3 && request.method === "PATCH") return v5JsonOk(await setActiveSticker(id, user.id, action[1], key), traceId);
    if (action[0] === "mode" && action.length === 1 && request.method === "PATCH") return v5JsonOk(await switchPocketMode(id, user.id, body, key), traceId);
    if (action[0] === "interact" && action.length === 1 && request.method === "POST") return v5JsonOk(await interactWithPocket(id, user.id, body, key), traceId);
    if (["chat", "letters"].includes(action[0]) && action.length === 1 && request.method === "POST") {
      if (action[0] === "chat" && request.headers.get("accept")?.includes("text/event-stream")) return pocketStream(() => pocketChat(id, user.id, body, key), traceId);
      return v5JsonOk(await pocketChat(id, user.id, body, key, action[0] === "letters"), traceId);
    }
    if (action[0] === "voices" && action.length === 2 && ["PATCH", "DELETE"].includes(request.method)) return v5JsonOk(await editVoice(id, user.id, action[1], body, key, request.method === "DELETE"), traceId);
    if (action[0] === "jobs" && action.length === 2) {
      const { twin } = await import("@/server/pocket/service").then((service) => service.getTwin(id, user.id));
      const job = await prisma.petPocketJob.findFirst({ where: { id: action[1], twinId: twin.id } });
      if (job) return v5JsonOk(publicJob(job), traceId);
    }
    throw new V5ApiError("NOT_FOUND", "功能入口不存在", 404);
  } catch (error) { return v5JsonError(error, traceId); }
}
export const POST = mutate;
export const PATCH = mutate;
export const DELETE = mutate;
