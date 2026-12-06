import { isIP } from "node:net";
import { V5ApiError } from "@/lib/auth/guard";

const provider = "credit-media";
const imageLimit = 20 * 1024 * 1024;
const videoLimit = 40 * 1024 * 1024;
const imageResponseLimit = 4 * Math.ceil(imageLimit / 3) + 64 * 1024;
const metadataLimit = 256 * 1024;
const requestTimeoutMs = 90_000;

type MediaConfig = { base: URL; key: string; imageModel: string; videoModel: string };
type SourceInput = { source: Buffer; mimeType: string; prompt: string; fetcher?: typeof fetch };

function upstreamError(code = "MEDIA_UPSTREAM_ERROR") {
  return new V5ApiError(code, "媒体生成服务暂时无法返回有效结果", 502);
}

function publicHostname(host: string) {
  const name = host.toLowerCase();
  return name.includes(".") && !name.endsWith(".") && !name.endsWith(".localhost") &&
    !name.endsWith(".local") && !isIP(name) && /^[a-z0-9.-]+$/.test(name);
}

function secureUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port && publicHostname(url.hostname)) return url;
  } catch {
    // Invalid configuration or a malformed upstream download URL.
  }
  return null;
}

function configuration(): MediaConfig | null {
  const key = process.env.CREDIT_MEDIA_API_KEY?.trim() || process.env.OPENDEV_API_KEY?.trim();
  const base = secureUrl(process.env.POCKET_MEDIA_BASE_URL?.trim() || "https://api.openai-next.com/v1");
  if (!key || !/^[\x21-\x7e]+$/.test(key) || !base || base.search || base.hash) return null;
  if (base.pathname === "/") base.pathname = "/v1";
  return {
    base,
    key,
    imageModel: process.env.POCKET_IMAGE_MODEL?.trim() || "gpt-image-2.5",
    videoModel: process.env.POCKET_VIDEO_MODEL?.trim() || "omni-fast",
  };
}

export function mediaCapabilities(): { image: boolean; video: boolean } {
  const enabled = configuration() !== null;
  return { image: enabled, video: enabled };
}

function requireConfig() {
  const config = configuration();
  if (!config) throw new V5ApiError("MEDIA_NOT_CONFIGURED", "媒体生成服务暂未配置", 503);
  return config;
}

function endpoint(config: MediaConfig, path: string) {
  return new URL(config.base.origin + config.base.pathname.replace(/\/+$/, "") + path);
}

function imageMime(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function sourceDataUrl(input: SourceInput) {
  if (!input.source.length || input.source.length > imageLimit || imageMime(input.source) !== input.mimeType) {
    throw new V5ApiError("INVALID_MEDIA_SOURCE", "请选择不超过 20MB 的 JPG、PNG 或 WebP 照片", 400);
  }
  return `data:${input.mimeType};base64,${input.source.toString("base64")}`;
}

async function readBounded(response: Response, limit: number) {
  if (!response.body) throw upstreamError("MEDIA_INVALID_RESPONSE");
  const reader = response.body.getReader();
  try {
    if (Number(response.headers.get("content-length")) > limit) throw upstreamError("MEDIA_RESULT_TOO_LARGE");
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > limit) throw upstreamError("MEDIA_RESULT_TOO_LARGE");
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function request<T>(fetcher: typeof fetch, url: URL, init: RequestInit, limit: number, decode: (response: Response, limit: number) => Promise<T>) {
  const signal = AbortSignal.timeout(requestTimeoutMs);
  try {
    const response = await fetcher(url, { ...init, redirect: "error", signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw upstreamError();
    }
    return await decode(response, limit);
  } catch (error) {
    if (error instanceof V5ApiError) throw error;
    throw upstreamError(signal.aborted ? "MEDIA_UPSTREAM_TIMEOUT" : "MEDIA_UPSTREAM_ERROR");
  }
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function firstData(row: Record<string, unknown>) {
  return Array.isArray(row.data) ? object(row.data[0]) : {};
}

function textField(value: unknown) {
  return typeof value === "string" && value.length ? value : undefined;
}

function contentType(response: Response) {
  return (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
}

function apiJson(config: MediaConfig, path: string, fetcher: typeof fetch, body?: object, limit = metadataLimit) {
  const headers = new Headers({ authorization: `Bearer ${config.key}` });
  if (body) headers.set("content-type", "application/json");
  return request(fetcher, endpoint(config, path), {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  }, limit, async (response, maximum) => {
    const bytes = await readBounded(response, maximum);
    try { return object(JSON.parse(bytes.toString("utf8"))); }
    catch { throw upstreamError("MEDIA_INVALID_RESPONSE"); }
  });
}

function downloadUrl(config: MediaConfig, value: string) {
  const url = secureUrl(value);
  const hosts = new Set((process.env.POCKET_MEDIA_DOWNLOAD_HOSTS || "").split(",").map((host) => host.trim().toLowerCase()));
  if (!url || url.hash || (url.hostname !== config.base.hostname && !hosts.has(url.hostname))) {
    throw upstreamError("MEDIA_DOWNLOAD_HOST_BLOCKED");
  }
  return url;
}

function decodeImage(bytes: Buffer, declaredMime?: string) {
  const mimeType = imageMime(bytes);
  if (!mimeType || (declaredMime && declaredMime !== mimeType && declaredMime !== "application/octet-stream")) {
    throw upstreamError("MEDIA_INVALID_IMAGE");
  }
  return { image: bytes, mimeType };
}

function base64Image(value: string) {
  if (value.length > 4 * Math.ceil(imageLimit / 3)) throw upstreamError("MEDIA_RESULT_TOO_LARGE");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > imageLimit) throw upstreamError("MEDIA_RESULT_TOO_LARGE");
  const canonical = bytes.toString("base64");
  if (value !== canonical && value !== canonical.replace(/=+$/, "")) {
    throw upstreamError("MEDIA_INVALID_IMAGE");
  }
  return decodeImage(bytes);
}

/** AI-generated portrait. Callers persist it with generated provenance. */
export async function generatePetPortrait(input: SourceInput & { style: "POCKET" | "KEEPSAKE" }): Promise<{ image: Buffer; mimeType: string; provider: string; model: string }> {
  const config = requireConfig();
  const fetcher = input.fetcher ?? fetch;
  const style = input.style === "KEEPSAKE" ? "写实级宠物肖像，星夜窗台与暖琥珀夜灯，保留参考图中的外观特征。" : "暖色手账绘本宠物插画，书桌陪伴场景，保留参考图中的外观特征。";
  const row = firstData(await apiJson(config, "/images/generations", fetcher, {
    model: config.imageModel,
    prompt: `${input.prompt}\n${style}`,
    image: [sourceDataUrl(input)],
    n: 1,
  }, imageResponseLimit));

  const encoded = textField(row.b64_json);
  const remote = textField(row.url);
  if (encoded) return { ...base64Image(encoded), provider, model: config.imageModel };
  if (!remote) throw upstreamError("MEDIA_INVALID_RESPONSE");
  const result = await request(fetcher, downloadUrl(config, remote), {}, imageLimit, async (response, maximum) =>
    decodeImage(await readBounded(response, maximum), contentType(response)));
  return { ...result, provider, model: config.imageModel };
}

function taskPath(id: string) {
  if (!id.trim() || id.length > 512 || id === "." || id === "..") throw upstreamError("MEDIA_INVALID_TASK_ID");
  try { return `/videos/${encodeURIComponent(id)}`; }
  catch { throw upstreamError("MEDIA_INVALID_TASK_ID"); }
}

/** Submit an AI-generated motion once. Resume with readPetMotion and the returned ID. */
export async function submitPetMotion(input: SourceInput): Promise<{ vendorTaskId: string; provider: string; model: string }> {
  const config = requireConfig();
  const row = await apiJson(config, "/videos", input.fetcher ?? fetch, {
    model: config.videoModel,
    prompt: input.prompt,
    image_url: sourceDataUrl(input),
  });
  const vendorTaskId = textField(row.task_id) ?? textField(row.id);
  if (!vendorTaskId) throw upstreamError("MEDIA_INVALID_TASK_ID");
  taskPath(vendorTaskId);
  return { vendorTaskId, provider, model: config.videoModel };
}

const completedStatuses = new Set(["completed", "succeeded", "finished", "done", "success"]);
const failedStatuses = new Set(["failed", "failure", "error", "cancelled", "canceled", "expired"]);
const runningStatuses = new Set(["queued", "running", "in_progress", "pending", "processing", "submitted", "created"]);

export async function readPetMotion(taskId: string, fetcher: typeof fetch = fetch): Promise<{ status: "RUNNING" | "FAILED" | "SUCCEEDED"; video?: Buffer; errorCode?: string }> {
  const config = requireConfig();
  const path = taskPath(taskId);
  const row = await apiJson(config, path, fetcher);
  const status = textField(row.status)?.trim().toLowerCase() ?? "";
  if (failedStatuses.has(status)) return { status: "FAILED", errorCode: "MEDIA_GENERATION_FAILED" };
  if (runningStatuses.has(status)) return { status: "RUNNING" };
  if (!completedStatuses.has(status)) throw upstreamError("MEDIA_INVALID_RESPONSE");

  const remote = textField(row.video_url) ?? textField(firstData(row).url);
  const url = remote ? downloadUrl(config, remote) : endpoint(config, `${path}/content`);
  const headers = remote ? undefined : { authorization: `Bearer ${config.key}` };
  const video = await request(fetcher, url, { headers }, videoLimit, async (response, maximum) => {
    const mime = contentType(response);
    if (mime && mime !== "video/mp4" && mime !== "application/octet-stream") {
      void response.body?.cancel().catch(() => undefined);
      throw upstreamError("MEDIA_INVALID_VIDEO");
    }
    const bytes = await readBounded(response, maximum);
    if (bytes.length < 16 || bytes.toString("latin1", 4, 8) !== "ftyp" || bytes.toString("latin1", 8, 12) === "qt  ") {
      throw upstreamError("MEDIA_INVALID_VIDEO");
    }
    return bytes;
  });
  return { status: "SUCCEEDED", video };
}
