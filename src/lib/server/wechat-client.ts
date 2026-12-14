import { createHash, randomUUID } from "node:crypto";
import { isDemoPassEnabledSync } from "@/server/demo-runtime";
import { createNonce, signWechatRequest } from "./wechat-signature";
import type { AuthIntent, PaymentAttempt, PaymentSnapshot, VerifiedIdentityResult, WechatGatewayClient } from "./wechat-contracts";

export class WechatGatewayError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 502, public readonly retryable = false, public readonly requestId?: string) { super(message); }
}

type FakeIntentRecord = AuthIntent & { codeChallenge: string; result: VerifiedIdentityResult; consumedKeys: Set<string> };
const fakeIntents = new Map<string, FakeIntentRecord>();
const fakePayments = new Map<string, PaymentSnapshot>();

function nowIso(offsetMs = 0) { return new Date(Date.now() + offsetMs).toISOString(); }
function base64UrlSha256(value: string) { return createHash("sha256").update(value).digest("base64url"); }

function fakeAllowed() {
  if (!isDemoPassEnabledSync()) throw new WechatGatewayError("CHANNEL_NOT_CONFIGURED", "真实微信网关未配置，假网关仅允许在演示模式运行", 503);
}

function fakeClient(): WechatGatewayClient & { setPaymentStatus(id: string, status: PaymentSnapshot["status"]): PaymentSnapshot } {
  return {
    async createAuthIntent(input) {
      fakeAllowed();
      const id = `fake_intent_${randomUUID()}`;
      const result: VerifiedIdentityResult = { authResultId: `fake_auth_${randomUUID()}`, subjectId: `fake_subject_${randomUUID()}`, profileVersion: "1", phone: { countryCode: "86", nationalNumber: "13800000000", verified: true }, wechatIdentity: { appId: "fake-miniapp", openId: `fake_openid_${id.slice(-12)}`, unionId: null }, verifiedAt: nowIso(), expiresAt: nowIso(5 * 60_000) };
      const record: FakeIntentRecord = { id, status: "READY", launchUrl: `/fake-wechat/authorize?intentId=${encodeURIComponent(id)}`, expiresAt: result.expiresAt, channelId: input.channelId, returnRouteKey: input.returnRouteKey, codeChallenge: input.codeChallenge, result, consumedKeys: new Set() };
      fakeIntents.set(id, record);
      return { id: record.id, status: record.status, launchUrl: record.launchUrl, expiresAt: record.expiresAt, channelId: record.channelId, returnRouteKey: record.returnRouteKey };
    },
    async getAuthIntent(id) {
      fakeAllowed();
      const record = fakeIntents.get(id);
      if (!record) throw new WechatGatewayError("NOT_FOUND", "授权意图不存在", 404);
      if (Date.parse(record.expiresAt) <= Date.now() && record.status !== "COMPLETED") record.status = "EXPIRED";
      return { id: record.id, status: record.status, launchUrl: record.launchUrl, expiresAt: record.expiresAt, channelId: record.channelId, returnRouteKey: record.returnRouteKey };
    },
    async consumeAuthIntent(id, verifier, idempotencyKey) {
      fakeAllowed();
      const record = fakeIntents.get(id);
      if (!record) throw new WechatGatewayError("NOT_FOUND", "授权意图不存在", 404);
      if (record.status === "COMPLETED" && record.consumedKeys.has(idempotencyKey)) return record.result;
      if (record.status === "COMPLETED") throw new WechatGatewayError("AUTH_RESULT_ALREADY_CONSUMED", "授权结果已消费，请使用原幂等键重试", 409);
      if (Date.parse(record.expiresAt) <= Date.now()) { record.status = "EXPIRED"; throw new WechatGatewayError("AUTH_INTENT_EXPIRED", "授权意图已过期", 410); }
      if (base64UrlSha256(verifier) !== record.codeChallenge) throw new WechatGatewayError("VERIFIER_INVALID", "授权校验失败", 401);
      record.status = "COMPLETED";
      record.consumedKeys.add(idempotencyKey);
      return record.result;
    },
    async createPayment(input) {
      fakeAllowed();
      const existing = [...fakePayments.values()].find((payment) => payment.clientPaymentRef === input.clientPaymentRef);
      if (existing) return existing;
      const payment: PaymentSnapshot = { paymentId: `fake_payment_${randomUUID()}`, clientPaymentRef: input.clientPaymentRef, status: "NOTPAY", version: "0", businessOrderId: input.businessOrderId, amountTotalCents: input.amountTotalCents, currency: input.currency, action: { type: "OPEN_MINIAPP", launchUrl: `/fake-wechat/pay?paymentId=${encodeURIComponent(input.clientPaymentRef)}`, expiresAt: nowIso(10 * 60_000) }, expiresAt: nowIso(10 * 60_000) };
      fakePayments.set(payment.paymentId, payment);
      return payment;
    },
    async getPayment(id) {
      fakeAllowed();
      const payment = fakePayments.get(id);
      if (!payment) throw new WechatGatewayError("NOT_FOUND", "支付记录不存在", 404);
      return payment;
    },
    async closePayment(id) {
      fakeAllowed();
      const payment = fakePayments.get(id);
      if (!payment) throw new WechatGatewayError("NOT_FOUND", "支付记录不存在", 404);
      if (payment.status === "SUCCESS") return payment;
      payment.status = "CLOSED";
      payment.version = String(Number(payment.version) + 1);
      return payment;
    },
    setPaymentStatus(id, status) {
      const payment = fakePayments.get(id);
      if (!payment) throw new WechatGatewayError("NOT_FOUND", "支付记录不存在", 404);
      payment.status = status;
      payment.version = String(Number(payment.version) + 1);
      if (status === "SUCCESS") { payment.externalPaymentId = payment.externalPaymentId ?? `fake_external_${randomUUID()}`; payment.payerTotalCents = payment.amountTotalCents; payment.evidenceType = "WECHAT_QUERY_VERIFIED"; payment.successTime = nowIso(); }
      return payment;
    },
  };
}

function config() {
  const baseUrl = process.env.WECHAT_GATEWAY_BASE_URL?.trim();
  if (!baseUrl) return null;
  const projectId = process.env.WECHAT_PROJECT_ID;
  const keyId = process.env.WECHAT_KEY_ID;
  const secret = process.env.WECHAT_REQUEST_SECRET;
  if (!projectId || !keyId || !secret) throw new WechatGatewayError("GATEWAY_CONFIG_INVALID", "微信网关请求签名配置不完整", 503);
  return { baseUrl: baseUrl.replace(/\/$/, ""), projectId, keyId, secret };
}

function unwrap<T>(body: unknown): T {
  if (body && typeof body === "object" && "data" in body && body.data !== undefined) return body.data as T;
  return body as T;
}

async function requestJson<T>(method: string, path: string, body: unknown, idempotencyKey?: string): Promise<T> {
  const cfg = config();
  if (!cfg) throw new WechatGatewayError("CHANNEL_NOT_CONFIGURED", "微信网关地址未配置", 503);
  const raw = body === undefined ? "" : JSON.stringify(body);
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = createNonce();
  const signature = signWechatRequest({ method, pathAndQuery: path, projectId: cfg.projectId, keyId: cfg.keyId, timestamp, nonce, idempotencyKey, body: raw }, cfg.secret);
  const response = await fetch(`${cfg.baseUrl}${path}`, { method, headers: { "content-type": "application/json", "accept": "application/json", "X-Project-Id": cfg.projectId, "X-Key-Id": cfg.keyId, "X-Timestamp": String(timestamp), "X-Nonce": nonce, "X-Signature": signature, ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) }, body: method === "GET" ? undefined : raw, cache: "no-store" });
  const text = await response.text();
  let parsed: unknown = undefined;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { throw new WechatGatewayError("GATEWAY_INVALID_RESPONSE", "微信网关返回非 JSON", 502, true); }
  if (!response.ok) {
    const error = parsed && typeof parsed === "object" && "error" in parsed ? parsed.error : parsed;
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : `HTTP_${response.status}`;
    const message = error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "微信网关请求失败";
    throw new WechatGatewayError(code, message, response.status, response.status >= 500 || response.status === 429);
  }
  return unwrap<T>(parsed);
}

function realClient(): WechatGatewayClient {
  return {
    createAuthIntent: (input, key) => requestJson<AuthIntent>("POST", "/v1/auth/intents", input, key),
    getAuthIntent: (id) => requestJson<AuthIntent>("GET", `/v1/auth/intents/${encodeURIComponent(id)}`, undefined),
    consumeAuthIntent: (id, verifier, key) => requestJson<VerifiedIdentityResult>("POST", `/v1/auth/intents/${encodeURIComponent(id)}/consume`, { verifier }, key),
    createPayment: (input, key) => requestJson<PaymentAttempt>("POST", "/v1/payments", input, key),
    getPayment: (id) => requestJson<PaymentSnapshot>("GET", `/v1/payments/${encodeURIComponent(id)}`, undefined),
    closePayment: (id, key) => requestJson<PaymentSnapshot>("POST", `/v1/payments/${encodeURIComponent(id)}/close`, {}, key),
  };
}

let client: WechatGatewayClient | undefined;
export function getWechatGatewayClient() {
  if (!client) client = config() ? realClient() : fakeClient();
  return client;
}
export function resetWechatGatewayClientForTests() { client = undefined; fakeIntents.clear(); fakePayments.clear(); }
export function getFakeWechatGatewayForTests() { fakeAllowed(); return fakeClient(); }
