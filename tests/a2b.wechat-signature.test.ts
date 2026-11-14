import { describe, expect, it } from "vitest";
import { NonceReplayGuard, buildSignaturePayload, signWechatRequest, verifyWebhookSignature, verifyWechatSignature } from "@/lib/server/wechat-signature";

const secret = Buffer.alloc(32, 0x11).toString("base64");

describe("A2b 微信签名契约", () => {
  it("uses the fixed eight-line request vector", () => {
    const payload = buildSignaturePayload({
      method: "post",
      pathAndQuery: "/v1/payments?b=2&a=1",
      projectId: "opc_lane_care",
      keyId: "key-1",
      timestamp: 1731578400,
      nonce: "nonce-1",
      idempotencyKey: "idem-1",
      body: "{}",
    });
    expect(payload).toBe("POST\n/v1/payments?b=2&a=1\nopc_lane_care\nkey-1\n1731578400\nnonce-1\nidem-1\n44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a\n");
    expect(signWechatRequest({ method: "post", pathAndQuery: "/v1/payments?b=2&a=1", projectId: "opc_lane_care", keyId: "key-1", timestamp: 1731578400, nonce: "nonce-1", idempotencyKey: "idem-1", body: "{}" }, secret)).toBe("hnFCjpNymzKk8FKtpH+pnqqQbfv+t6b4w/uijiZKW6A=");
  });

  it("verifies request time, signature and nonce exactly once", () => {
    const replayGuard = new NonceReplayGuard();
    const input = { method: "GET", pathAndQuery: "/v1/payments/missing", projectId: "opc_lane_care", keyId: "key-1", timestamp: 1_700_000_000, nonce: "same", body: "" };
    const signature = signWechatRequest(input, secret);
    expect(verifyWechatSignature({ ...input, signature, secret, now: 1_700_000_000, replayGuard })).toEqual({ ok: true });
    expect(verifyWechatSignature({ ...input, signature, secret, now: 1_700_000_000, replayGuard })).toEqual({ ok: false, code: "NONCE_REPLAY" });
    expect(verifyWechatSignature({ ...input, signature: "bad", secret, now: 1_700_000_000, replayGuard: new NonceReplayGuard() })).toEqual({ ok: false, code: "SIGNATURE_INVALID" });
    expect(verifyWechatSignature({ ...input, signature, secret, now: 1_700_000_301, replayGuard: new NonceReplayGuard() })).toEqual({ ok: false, code: "SIGNATURE_EXPIRED" });
  });

  it("uses eventId as the webhook seventh line", () => {
    const input = { method: "POST", pathAndQuery: "/api/integrations/wechat/events", projectId: "opc_lane_care", keyId: "key-1", timestamp: 1_700_000_000, nonce: "event-nonce", eventId: "evt-1", body: '{"ok":true}' };
    const signature = signWechatRequest(input, secret);
    expect(verifyWebhookSignature({ ...input, signature, secret, now: 1_700_000_000, replayGuard: new NonceReplayGuard() })).toEqual({ ok: true });
    expect(buildSignaturePayload(input).split("\n")[6]).toBe("evt-1");
  });
});
