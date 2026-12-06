import { createHash, createPrivateKey, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";

const deviceFileSchema = z.object({
  version: z.literal(1),
  hub_url: z.string().trim().url(),
  project_id: z.string().trim().min(1).max(64),
  device_id: z.string().trim().min(1).max(128),
  private_key: z.string().trim().min(32),
});

export type AiKeyHubDevice = {
  hubUrl: string;
  hubHost: string;
  projectId: string;
  deviceId: string;
  privateKeyPem: string;
  privateKeyObject: KeyObject;
};

type CacheEntry = {
  mtimeMs: number;
  device: AiKeyHubDevice;
};

const deviceCache = new Map<string, CacheEntry>();

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function normalizeOrigin(rawUrl: string): { origin: string; host: string } {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("AIKEYHUB_INVALID_URL");
  }
  return { origin: parsed.origin, host: parsed.host };
}

/**
 * 读取外部 AIKeyHub device.json 凭据并缓存解析后的 Ed25519 私钥对象。
 * 任何读取、解析或私钥格式错误都返回 undefined，避免暴露私钥路径或内容。
 */
export function loadAiKeyHubDevice(deviceFilePath: string | undefined): AiKeyHubDevice | undefined {
  const trimmed = deviceFilePath?.trim();
  if (!trimmed) return undefined;
  const resolved = path.resolve(trimmed);
  try {
    const stat = statSync(resolved);
    const cached = deviceCache.get(resolved);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.device;
    }
    const raw = readFileSync(resolved, "utf8");
    const parsed = deviceFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    const { origin, host } = normalizeOrigin(parsed.data.hub_url);
    const privateKeyObject = createPrivateKey(parsed.data.private_key);
    if (privateKeyObject.asymmetricKeyType !== "ed25519") return undefined;
    const device: AiKeyHubDevice = {
      hubUrl: origin,
      hubHost: host,
      projectId: parsed.data.project_id,
      deviceId: parsed.data.device_id,
      privateKeyPem: parsed.data.private_key,
      privateKeyObject,
    };
    deviceCache.set(resolved, { mtimeMs: stat.mtimeMs, device });
    return device;
  } catch {
    return undefined;
  }
}

export function clearAiKeyHubDeviceCache(): void {
  deviceCache.clear();
}

export function buildAiKeyHubSignedRequest(input: {
  device: AiKeyHubDevice;
  bodyText: string;
  method?: "POST";
  endpointPath?: string;
  localUrl?: string;
  requestId?: string;
  nowMs?: number;
}): {
  url: string;
  headers: Record<string, string>;
  requestId: string;
  token: string;
} {
  const method = input.method ?? "POST";
  const endpointPath = input.endpointPath ?? "/v1/chat/completions";
  const requestId = input.requestId ?? `shtq-${randomUUID().replace(/-/g, "")}`;
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const bodySha256 = createHash("sha256").update(Buffer.from(input.bodyText, "utf8")).digest("hex");
  const jti = `jti-${randomBytes(16).toString("hex")}`;

  const header = { alg: "EdDSA", typ: "JWT", kid: input.device.deviceId };
  const claims = {
    iss: input.device.deviceId,
    sub: input.device.deviceId,
    aud: input.device.hubUrl,
    iat: nowSec,
    nbf: nowSec - 1,
    exp: nowSec + 30,
    jti,
    project_id: input.device.projectId,
    body_sha256: bodySha256,
    rid: requestId,
    htm: method,
    htu: endpointPath,
  };

  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(claims))}`;
  const signature = sign(null, Buffer.from(signingInput, "utf8"), input.device.privateKeyObject).toString("base64url");
  const token = `${signingInput}.${signature}`;

  const targetBase = (input.localUrl?.trim() || input.device.hubUrl).replace(/\/$/, "");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
    "idempotency-key": requestId,
  };
  try {
    const targetHost = new URL(targetBase).host;
    if (targetHost !== input.device.hubHost) {
      headers.host = input.device.hubHost;
    }
  } catch {
    // 非法 URL 会在 fetch 阶段抛出固定网络错误码
  }

  return {
    url: `${targetBase}${endpointPath}`,
    headers,
    requestId,
    token,
  };
}

/**
 * Node 原生 fetch (undici) 按 Fetch 规范会忽略自定义 Host 头。
 * 同机通过 AIKEYHUB_LOCAL_URL (如 http://127.0.0.1:9410) 直连 AIKeyHub 时，
 * 需要将 Host 头设为 device.hubHost 以通过 TrustedHostMiddleware 校验。
 */
export function postWithHostOverride(
  url: string,
  init: { headers: Record<string, string>; body: string; signal?: AbortSignal },
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === "https:" ? https : http;
    const bodyBuffer = Buffer.from(init.body, "utf8");
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: "POST",
        headers: {
          ...init.headers,
          "content-length": String(bodyBuffer.byteLength),
        },
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) headers.append(key, item);
          } else {
            headers.set(key, value);
          }
        }
        const webStream = Readable.toWeb(res) as ReadableStream<Uint8Array>;
        resolve(new Response(webStream, { status, headers }));
      },
    );

    const onAbort = () => {
      req.destroy(new Error("ABORTED"));
      reject(new Error("ABORTED"));
    };
    if (init.signal) {
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener("abort", onAbort, { once: true });
    }
    req.on("error", (err) => {
      init.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    req.on("response", () => {
      init.signal?.removeEventListener("abort", onAbort);
    });
    req.end(bodyBuffer);
  });
}
