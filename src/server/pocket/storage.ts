import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { V5ApiError } from "@/lib/auth/guard";

const execute = promisify(execFile);
export const MAX_POCKET_BYTES = 40 * 1024 * 1024;
const mimeExtensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "audio/wav": "wav", "audio/mpeg": "mp3", "image/gif": "gif" };
export const storageRoot = () => path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
export function privateFile(key: string) {
  const root = storageRoot();
  const file = path.resolve(root, key);
  if (!file.startsWith(`${root}${path.sep}`)) throw new V5ApiError("INVALID_ASSET_PATH", "素材路径无效", 400);
  return file;
}
export async function writePrivate(buffer: Buffer, mimeType: string) {
  const key = `pocket/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.${mimeExtensions[mimeType] || "bin"}`;
  const file = privateFile(key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, buffer, { flag: "wx" });
  return { storageKey: key, sha256: createHash("sha256").update(buffer).digest("hex"), byteLength: buffer.byteLength, mimeType };
}

export function ffmpegPath() { return process.env.FFMPEG_PATH?.trim() || "ffmpeg"; }
async function ffmpeg(args: string[]) {
  try { return await execute(ffmpegPath(), ["-hide_banner", "-nostdin", ...args], { timeout: 45_000, maxBuffer: 1024 * 1024, windowsHide: true }); }
  catch { throw new V5ApiError("MEDIA_PROCESSING_UNAVAILABLE", "视频处理暂时不可用，请稍后重试或先上传照片", 503); }
}

/** Preserve original bytes privately; a metadata-free preview is served to clients. */
export async function prepareUpload(buffer: Buffer, mimeType: string) {
  if (!buffer.length || buffer.length > MAX_POCKET_BYTES) throw new V5ApiError("FILE_TOO_LARGE", "请上传不超过 40MB 的照片或 3–15 秒视频", 400);
  if (!["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm"].includes(mimeType)) {
    throw new V5ApiError("UNSUPPORTED_MEDIA", "支持 JPG、PNG、WebP 照片和 MP4、MOV、WebM 视频", 400);
  }
  if (mimeType.startsWith("image/")) {
    let preview: Buffer;
    try { preview = await sharp(buffer, { limitInputPixels: 40_000_000 }).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).webp({ quality: 88 }).toBuffer(); }
    catch { throw new V5ApiError("INVALID_IMAGE", "照片无法读取，请换一张 JPG、PNG 或 WebP 照片", 400); }
    const original = await writePrivate(buffer, mimeType);
    const display = await writePrivate(preview, "image/webp");
    return { ...original, kind: "IMAGE", durationMs: null, metadata: { previewStorageKey: display.storageKey, previewMimeType: "image/webp" } };
  }
  const original = await writePrivate(buffer, mimeType);
  const input = privateFile(original.storageKey);
  const output = privateFile(`pocket/tmp/${randomUUID()}.mp4`);
  await mkdir(path.dirname(output), { recursive: true });
  try {
    const probe = await ffmpeg(["-i", input, "-t", "0", "-f", "null", "-"]);
    const duration = probe.stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
    const seconds = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0;
    if (seconds < 3 || seconds > 15.2 || !/Video:/.test(probe.stderr)) throw new V5ApiError("INVALID_VIDEO_DURATION", "请上传 3–15 秒的有效视频", 400);
    await ffmpeg(["-y", "-i", input, "-map_metadata", "-1", "-vf", "scale=w='min(960,iw)':h=-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-c:a", "aac", "-movflags", "+faststart", output]);
    const display = await writePrivate(await readFile(output), "video/mp4");
    return { ...original, kind: "VIDEO", durationMs: Math.round(seconds * 1000), metadata: { previewStorageKey: display.storageKey, previewMimeType: "video/mp4", hasAudio: /Audio:/.test(probe.stderr) } };
  } catch (error) {
    await rm(input, { force: true });
    throw error;
  } finally { await rm(output, { force: true }); }
}

export async function videoPoster(key: string) {
  const output = privateFile(`pocket/tmp/${randomUUID()}.jpg`);
  await mkdir(path.dirname(output), { recursive: true });
  try {
    await ffmpeg(["-y", "-ss", "0.15", "-i", privateFile(key), "-frames:v", "1", "-vf", "scale=720:-2", output]);
    return await readFile(output);
  } finally { await rm(output, { force: true }); }
}

export async function photoSticker(buffer: Buffer) {
  const image = await sharp(buffer).rotate().resize(288, 288, { fit: "cover" }).png().toBuffer();
  return sharp({ create: { width: 320, height: 340, channels: 4, background: "#FFFDF9" } })
    .composite([{ input: image, left: 16, top: 16 }]).png().toBuffer();
}

export async function extractVoice(key: string, startMs: number, durationMs: number) {
  const output = privateFile(`pocket/tmp/${randomUUID()}.wav`);
  await mkdir(path.dirname(output), { recursive: true });
  try {
    await ffmpeg(["-y", "-ss", String(startMs / 1000), "-i", privateFile(key), "-t", String(durationMs / 1000), "-vn", "-af", "highpass=f=80,lowpass=f=10000", "-ar", "24000", "-ac", "1", "-map_metadata", "-1", output]);
    return await readFile(output);
  } finally { await rm(output, { force: true }); }
}

export async function videoGif(key: string) {
  const output = privateFile(`pocket/tmp/${randomUUID()}.gif`);
  await mkdir(path.dirname(output), { recursive: true });
  try {
    await ffmpeg(["-y", "-i", privateFile(key), "-t", "3", "-filter_complex", "[0:v]fps=10,scale=288:288:force_original_aspect_ratio=decrease,pad=320:340:(ow-iw)/2:(oh-ih)/2:color=white,split[a][b];[a]palettegen[p];[b][p]paletteuse", "-loop", "0", output]);
    return await readFile(output);
  } finally { await rm(output, { force: true }); }
}
