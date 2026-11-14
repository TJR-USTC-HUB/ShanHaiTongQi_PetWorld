import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { handleError, jsonIntegrationError } from "@/app/api/_utils";
import { PROJECT_ID } from "@/server/integration/identity-sync";
import { applyWechatPaymentEvent } from "@/server/integration/payment-sync";
import { applyIdentityEvent } from "@/server/integration/identity-events";
import { verifyWebhookSignature } from "@/lib/server/wechat-signature";
import type { WechatEventEnvelope } from "@/lib/server/wechat-contracts";

const MAX_EVENT_BYTES = 256 * 1024;

export async function POST(request: NextRequest) {
  const headers = { "cache-control": "no-store" };
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_EVENT_BYTES) return jsonIntegrationError("PAYLOAD_TOO_LARGE", "事件正文过大", 413);
    const eventId = (request.headers.get("x-event-id") ?? request.headers.get("x-wechat-event-id"))?.trim();
    const projectId = request.headers.get("x-project-id")?.trim();
    const keyId = request.headers.get("x-key-id")?.trim();
    const timestamp = request.headers.get("x-timestamp")?.trim();
    const nonce = request.headers.get("x-nonce")?.trim();
    const signature = request.headers.get("x-signature")?.trim();
    const secret = process.env.WECHAT_WEBHOOK_SECRET;
    if (!eventId || !projectId || !keyId || !timestamp || !nonce || !signature || !secret) return jsonIntegrationError("SIGNATURE_INVALID", "Webhook 签名头不完整", 401);
    const verified = verifyWebhookSignature({ method: request.method, pathAndQuery: new URL(request.url).pathname + new URL(request.url).search, projectId, keyId, timestamp, nonce, eventId, body: raw, signature, secret });
    if (!verified.ok) return jsonIntegrationError(verified.code, "Webhook 签名校验失败", verified.code === "SIGNATURE_EXPIRED" ? 401 : 401);
    if (projectId !== PROJECT_ID) return jsonIntegrationError("PROJECT_MISMATCH", "事件项目不匹配", 403);
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return jsonIntegrationError("INVALID_INPUT", "事件正文不是有效 JSON", 400); }
    if (!parsed || typeof parsed !== "object") return jsonIntegrationError("INVALID_INPUT", "事件格式无效", 400);
    const envelope = parsed as Partial<WechatEventEnvelope>;
    if (envelope.eventId !== eventId) return jsonIntegrationError("EVENT_ID_MISMATCH", "事件编号不匹配", 400);
    if (envelope.projectId !== projectId) return jsonIntegrationError("PROJECT_MISMATCH", "事件项目不匹配", 403);
    if (!envelope.eventType || !envelope.aggregateId || envelope.aggregateVersion === undefined || !envelope.data) return jsonIntegrationError("INVALID_INPUT", "事件字段不完整", 400);
    const payloadSha256 = createHash("sha256").update(raw, "utf8").digest();
    if (envelope.eventType.startsWith("identity.")) await applyIdentityEvent(envelope as WechatEventEnvelope);
    else await applyWechatPaymentEvent(envelope as WechatEventEnvelope, undefined, payloadSha256);
    return new NextResponse(null, { status: 204, headers });
  } catch (error) {
    const response = handleError(error);
    Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  }
}
