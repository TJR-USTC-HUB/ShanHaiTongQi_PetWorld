import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getFakeWechatGatewayForTests, resetWechatGatewayClientForTests } from "@/lib/server/wechat-client";
import { createAuthIntent, consumeAuthIntent, getAuthIntentForBrowser, PROJECT_ID } from "@/server/integration/identity-sync";
import { applyWechatPaymentEvent, createPayment, eventFromWebhook, getPaymentStatus } from "@/server/integration/payment-sync";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let petId = "";
let orderId = "";
let paymentId = "";
let externalPaymentId = "";

describe("A2b fake gateway integration flow", () => {
  beforeAll(async () => {
    process.env.DEMO_MODE = "true";
    process.env.WECHAT_GATEWAY_BASE_URL = "";
    resetWechatGatewayClientForTests();
    const owner = await prisma.user.create({ data: { displayName: `A2b flow owner ${suffix}`, phone: `a2b-flow-${suffix}` } });
    ownerId = owner.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: `a2b-flow-${suffix}`, name: "流程测试宠物", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, petId, status: "CONFIRMED", priceCents: 1200, requestRaw: "流程测试" } });
    orderId = order.id;
  });

  it("binds auth intent to its browser, rejects wrong verifier, and is idempotent", async () => {
    const first = await createAuthIntent({ returnRouteKey: "login_complete" });
    expect(first.verifier.length).toBeGreaterThanOrEqual(43);
    await expect(getAuthIntentForBrowser(first.row.id, "wrong-browser")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(consumeAuthIntent({ intentId: first.row.id, browserBinding: first.browserBinding, verifier: `${first.verifier}x`, idempotencyKey: `auth-wrong-${suffix}` })).rejects.toMatchObject({ code: "VERIFIER_INVALID" });
    const consumed = await consumeAuthIntent({ intentId: first.row.id, browserBinding: first.browserBinding, verifier: first.verifier, idempotencyKey: `auth-once-${suffix}` });
    const retried = await consumeAuthIntent({ intentId: first.row.id, browserBinding: first.browserBinding, verifier: first.verifier, idempotencyKey: `auth-once-${suffix}` });
    expect(retried.localUserId).toBe(consumed.localUserId);
    const second = await createAuthIntent();
    await expect(consumeAuthIntent({ intentId: second.row.id, browserBinding: second.browserBinding, verifier: second.verifier, idempotencyKey: `auth-conflict-${suffix}` })).rejects.toMatchObject({ code: "ACCOUNT_LINK_REQUIRED" });
    const expired = await createAuthIntent();
    await prisma.authIntent.update({ where: { id: expired.row.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    await expect(getAuthIntentForBrowser(expired.row.id, expired.browserBinding)).rejects.toMatchObject({ code: "AUTH_INTENT_EXPIRED" });
  });

  it("locks the server amount, enforces active-payment idempotency, and records verified success", async () => {
    const first = await createPayment({ actorId: ownerId, orderId, idempotencyKey: `payment-once-${suffix}`, description: "流程测试" });
    paymentId = first.id;
    expect(first.amountTotalCents).toBe(1200);
    expect(first.status).toBe("NOTPAY");
    const retry = await createPayment({ actorId: ownerId, orderId, idempotencyKey: `payment-once-${suffix}`, description: "篡改描述不影响锁定报价" });
    expect(retry.id).toBe(first.id);
    await expect(createPayment({ actorId: ownerId, orderId, idempotencyKey: `payment-second-${suffix}` })).rejects.toMatchObject({ code: "ACTIVE_PAYMENT_EXISTS" });

    const fake = getFakeWechatGatewayForTests() as ReturnType<typeof getFakeWechatGatewayForTests> & { setPaymentStatus(id: string, status: "SUCCESS"): unknown };
    const snapshot = fake.setPaymentStatus(first.externalPaymentId!, "SUCCESS") as { externalPaymentId?: string };
    externalPaymentId = snapshot.externalPaymentId ?? first.externalPaymentId!;
    const paid = await getPaymentStatus({ actorId: ownerId, paymentId });
    expect(paid.status).toBe("SUCCESS");
    expect(paid.version).toBe("1");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, paidPaymentId: true } });
    expect(order.status).toBe("CONFIRMED");
    expect(order.paidPaymentId).toBe(paymentId);
  });

  it("rejects a tampered event and ignores an older payment snapshot", async () => {
    const tampered = eventFromWebhook({ eventId: `evt-tampered-${suffix}`, projectId: PROJECT_ID, eventType: "payment.succeeded", aggregateId: externalPaymentId, aggregateVersion: "2", data: { paymentId: externalPaymentId, clientPaymentRef: paymentId, businessOrderId: orderId, amountTotalCents: 1, currency: "CNY", status: "SUCCESS", externalPaymentId, mchid: "DEMO", outTradeNo: "OUT-TAMPERED", transactionId: "TX-TAMPERED", successTime: new Date().toISOString(), evidenceType: "WECHAT_NOTIFY_VERIFIED" } });
    await expect(applyWechatPaymentEvent(tampered)).rejects.toMatchObject({ code: "PAYMENT_AMOUNT_MISMATCH" });
    const stale = eventFromWebhook({ eventId: `evt-stale-${suffix}`, projectId: PROJECT_ID, eventType: "payment.closed", aggregateId: externalPaymentId, aggregateVersion: "0", data: { paymentId: externalPaymentId, clientPaymentRef: paymentId, businessOrderId: orderId, amountTotalCents: 1200, currency: "CNY", status: "CLOSED" } });
    await expect(applyWechatPaymentEvent(stale)).resolves.toBe("stale");
    const row = await prisma.paymentOrder.findUniqueOrThrow({ where: { id: paymentId }, select: { status: true, providerVersion: true } });
    expect(row.status).toBe("SUCCESS");
    expect(row.providerVersion.toString()).toBe("1");
  });
});

afterAll(async () => {
  if (paymentId) {
    await prisma.businessOutbox.deleteMany({ where: { paymentId } });
    await prisma.webhookInbox.deleteMany({ where: { projectId: PROJECT_ID, aggregateId: { in: [paymentId, externalPaymentId] } } });
  }
  await prisma.authIntent.deleteMany({ where: { projectId: PROJECT_ID } });
  await prisma.wechatAccount.deleteMany({ where: { projectId: PROJECT_ID } });
  await prisma.integrationSubject.deleteMany({ where: { projectId: PROJECT_ID } });
  await prisma.$executeRaw`ALTER TABLE "Order" DISABLE TRIGGER order_paid_payment_once`;
  if (orderId) await prisma.order.update({ where: { id: orderId }, data: { paidPaymentId: null } });
  await prisma.$executeRaw`ALTER TABLE "Order" ENABLE TRIGGER order_paid_payment_once`;
  if (paymentId) await prisma.paymentOrder.deleteMany({ where: { id: paymentId } });
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  resetWechatGatewayClientForTests();
  await prisma.$disconnect();
});
