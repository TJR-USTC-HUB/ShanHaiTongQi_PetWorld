import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { createPayment, getPaymentStatus, applyWechatPaymentEvent, eventFromWebhook } from "@/server/integration/payment-sync";
import { getFakeWechatGatewayForTests, resetWechatGatewayClientForTests } from "@/lib/server/wechat-client";
import { runBusinessOutboxOnce } from "../workers/business-outbox";

process.env.DEMO_MODE = "true";
process.env.WECHAT_GATEWAY_BASE_URL = "";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let otherId = "";
let petId = "";
let orderId = "";

describe("A2b payment domain service", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `A2b pay owner ${suffix}`, phone: `a2b-pay-owner-${suffix}` } });
    const other = await prisma.user.create({ data: { displayName: `A2b pay other ${suffix}`, phone: `a2b-pay-other-${suffix}` } });
    ownerId = owner.id; otherId = other.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: `a2b-pay-${suffix}`, name: "支付测试宠物", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, petId, status: "CONFIRMED", priceCents: 2990 } });
    orderId = order.id;
  });

  it("uses the locked order amount and is idempotent", async () => {
    const key = `payment-${suffix}`;
    const first = await createPayment({ actorId: ownerId, orderId, idempotencyKey: key });
    const retry = await createPayment({ actorId: ownerId, orderId, idempotencyKey: key });
    expect(retry.id).toBe(first.id);
    expect(first.amountTotalCents).toBe(2990);
    await expect(createPayment({ actorId: ownerId, orderId, idempotencyKey: `payment-active-${suffix}` })).rejects.toMatchObject({ code: "ACTIVE_PAYMENT_EXISTS" });
  });

  it("rejects a non-owner and records success without advancing fulfillment", async () => {
    const row = await prisma.paymentOrder.findFirstOrThrow({ where: { projectId: "opc_lane_care", businessOrderId: orderId } });
    await expect(getPaymentStatus({ actorId: otherId, paymentId: row.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const fake = getFakeWechatGatewayForTests() as { setPaymentStatus(id: string, status: "SUCCESS"): unknown };
    fake.setPaymentStatus(row.externalPaymentId!, "SUCCESS");
    const result = await getPaymentStatus({ actorId: ownerId, paymentId: row.id });
    expect(result.status).toBe("SUCCESS");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe("CONFIRMED");
    expect(order.paidPaymentId).toBe(row.id);
  });

  it("ignores stale payment snapshots and detects event hash conflicts", async () => {
    const payment = await prisma.paymentOrder.findUniqueOrThrow({ where: { id: (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).paidPaymentId! } });
    const eventId = `stale-${suffix}`;
    const stale = eventFromWebhook({ eventId, projectId: "opc_lane_care", eventType: "payment.closed", aggregateId: payment.externalPaymentId!, aggregateVersion: "0", data: { paymentId: payment.externalPaymentId, clientPaymentRef: payment.id, businessOrderId: orderId, localUserRef: ownerId, amountTotalCents: payment.amountTotalCents, currency: "CNY", status: "CLOSED" } });
    await expect(applyWechatPaymentEvent(stale)).resolves.toBe("stale");
    const duplicate = await applyWechatPaymentEvent(stale);
    expect(duplicate).toBe("duplicate");
    const conflict = { ...stale, data: { ...stale.data, amountTotalCents: 1 } };
    await expect(applyWechatPaymentEvent(conflict)).rejects.toMatchObject({ code: "EVENT_ID_CONFLICT" });
  });

  it("handles twenty concurrent deliveries of one event with one inbox row", async () => {
    const payment = await prisma.paymentOrder.findFirstOrThrow({ where: { projectId: "opc_lane_care", businessOrderId: orderId } });
    const eventId = `concurrent-${suffix}`;
    const event = eventFromWebhook({ eventId, projectId: "opc_lane_care", eventType: "payment.succeeded", aggregateId: payment.externalPaymentId!, aggregateVersion: payment.providerVersion.toString(), data: { paymentId: payment.externalPaymentId, clientPaymentRef: payment.id, businessOrderId: orderId, localUserRef: ownerId, amountTotalCents: payment.amountTotalCents, payerTotalCents: payment.amountTotalCents, currency: "CNY", status: "SUCCESS", externalPaymentId: payment.externalPaymentId, mchid: "DEMO", outTradeNo: `P-${payment.id.replaceAll("-", "").slice(0, 26)}`, transactionId: `TX-${payment.id.replaceAll("-", "").slice(0, 24)}`, successTime: new Date().toISOString(), evidenceType: "WECHAT_NOTIFY_VERIFIED" } });
    const results = await Promise.all(Array.from({ length: 20 }, () => applyWechatPaymentEvent(event)));
    expect(results.filter((result) => result === "applied")).toHaveLength(1);
    expect(results.filter((result) => result === "duplicate")).toHaveLength(19);
    expect(await prisma.webhookInbox.count({ where: { projectId: "opc_lane_care", eventId } })).toBe(1);
  });

  it("leases and retries an outbox item before running it", async () => {
    const payment = await prisma.paymentOrder.findFirstOrThrow({ where: { projectId: "opc_lane_care", businessOrderId: orderId } });
    const item = await prisma.businessOutbox.create({ data: { id: randomUUID(), projectId: "opc_lane_care", paymentId: payment.id, sourceEventId: `worker-${suffix}`, eventType: "TEST_WORK", businessOperationKey: `worker:${suffix}`, payload: {} } });
    const seen: string[] = [];
    const result = await runBusinessOutboxOnce({ owner: `test-worker-${suffix}`, db: prisma, handler: async (work) => { seen.push(work.id); } });
    expect(result.some((entry) => entry.id === item.id && entry.status === "DONE")).toBe(true);
    expect(seen).toContain(item.id);
  });
});

afterAll(async () => {
  await prisma.businessOutbox.deleteMany({ where: { projectId: "opc_lane_care", businessOperationKey: { startsWith: `worker:${suffix}` } } });
  const payments = await prisma.paymentOrder.findMany({ where: { projectId: "opc_lane_care", businessOrderId: orderId }, select: { id: true } });
  // Prisma may use different pooled connections for separate calls. Disable
  // the one-time-link trigger and reset the fixture on the same connection.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`ALTER TABLE "Order" DISABLE TRIGGER order_paid_payment_once`;
    await tx.order.update({ where: { id: orderId }, data: { paidPaymentId: null } });
    await tx.$executeRaw`ALTER TABLE "Order" ENABLE TRIGGER order_paid_payment_once`;
  });
  await prisma.webhookInbox.deleteMany({ where: { projectId: "opc_lane_care", eventId: { in: [`stale-${suffix}`, `concurrent-${suffix}`] } } });
  await prisma.businessOutbox.deleteMany({ where: { paymentId: { in: payments.map((payment) => payment.id) } } });
  await prisma.paymentOrder.deleteMany({ where: { id: { in: payments.map((payment) => payment.id) } } });
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (otherId) await prisma.user.delete({ where: { id: otherId } });
  resetWechatGatewayClientForTests();
  await prisma.$disconnect();
});
