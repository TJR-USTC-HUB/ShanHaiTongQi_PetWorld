import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SIGNATURE_TIMESTAMP_TOLERANCE_SECONDS = 300;

export interface SignatureInput {
  method: string;
  pathAndQuery: string;
  projectId: string;
  keyId: string;
  timestamp: number | string;
  nonce: string;
  idempotencyKey?: string;
  eventId?: string;
  body?: string | Buffer;
}

export interface SignatureHeaders {
  "X-Project-Id": string;
  "X-Key-Id": string;
  "X-Timestamp": string;
  "X-Nonce": string;
  "X-Signature": string;
  "Idempotency-Key"?: string;
}

function bodySha256(body: string | Buffer = "") {
  return createHash("sha256").update(body).digest("hex");
}

export function decodeBase64Secret(secret: string, name = "WECHAT_SECRET") {
  if (!secret) throw new Error(`${name} is missing`);
  const decoded = Buffer.from(secret, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== secret) throw new Error(`${name} must be canonical Base64 for a 32-byte key`);
  return decoded;
}

export function buildSignaturePayload(input: SignatureInput) {
  const seventh = input.eventId ?? input.idempotencyKey ?? "";
  return [input.method.toUpperCase(), input.pathAndQuery, input.projectId, input.keyId, String(input.timestamp), input.nonce, seventh, bodySha256(input.body)].join("\n") + "\n";
}

export function signWechatRequest(input: SignatureInput, secret: string | Buffer) {
  const key = Buffer.isBuffer(secret) ? secret : decodeBase64Secret(secret);
  return createHmac("sha256", key).update(buildSignaturePayload(input), "utf8").digest("base64");
}

export function createNonce() { return randomBytes(16).toString("hex"); }

export class NonceReplayGuard {
  private readonly entries = new Map<string, number>();
  constructor(private readonly ttlSeconds = SIGNATURE_TIMESTAMP_TOLERANCE_SECONDS) {}
  use(scope: string, nonce: string, now = Math.floor(Date.now() / 1000)) {
    for (const [key, expiry] of this.entries) if (expiry <= now) this.entries.delete(key);
    const key = `${scope}:${nonce}`;
    if (this.entries.has(key)) return false;
    this.entries.set(key, now + this.ttlSeconds);
    return true;
  }
  clear() { this.entries.clear(); }
}

export const defaultNonceReplayGuard = new NonceReplayGuard();

function verifyTimestamp(timestamp: string, now: number, toleranceSeconds: number) {
  const value = Number(timestamp);
  return Number.isInteger(value) && Math.abs(now - value) <= toleranceSeconds;
}

function secureEqual(actual: string, expected: string) {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyWechatSignature(input: SignatureInput & { signature: string; secret: string | Buffer; now?: number; toleranceSeconds?: number; replayGuard?: NonceReplayGuard }) {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? SIGNATURE_TIMESTAMP_TOLERANCE_SECONDS;
  if (!verifyTimestamp(String(input.timestamp), now, tolerance)) return { ok: false as const, code: "SIGNATURE_EXPIRED" as const };
  const expected = signWechatRequest(input, input.secret);
  if (!secureEqual(input.signature, expected)) return { ok: false as const, code: "SIGNATURE_INVALID" as const };
  const guard = input.replayGuard ?? defaultNonceReplayGuard;
  const scope = `${input.projectId}:${input.keyId}:${input.eventId ? "event" : "request"}`;
  if (!guard.use(scope, input.nonce, now)) return { ok: false as const, code: "NONCE_REPLAY" as const };
  return { ok: true as const };
}

export function verifyRequestSignature(input: SignatureInput & { signature: string; secret: string | Buffer; now?: number; toleranceSeconds?: number; replayGuard?: NonceReplayGuard }) {
  return verifyWechatSignature(input);
}

export function verifyWebhookSignature(input: SignatureInput & { signature: string; secret: string | Buffer; eventId: string; now?: number; toleranceSeconds?: number; replayGuard?: NonceReplayGuard }) {
  return verifyWechatSignature({ ...input, idempotencyKey: undefined });
}
