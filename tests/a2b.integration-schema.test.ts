import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let userId = "";
let petId = "";
let orderId = "";
let subjectId = "";

async function createPayment(id: string, status: string = "CREATING") {
  return prisma.paymentOrder.create({
    data: {
      id,
      projectId: `schema-test-${suffix}`,
      requestIdempotencyKey: `request-${id}`,
      businessOrderId: orderId,
      localUserId: userId,
      subjectRowId: subjectId,
      channelId: "miniapp_bridge",
      amountTotalCents: 2990,
      status,
    },
  });
}

describe("A2b integration schema constraints", () => {
  beforeAll(async () => {
    const user = await prisma.user.create({ data: { displayName: `A2b schema ${suffix}`, phone: `a2b-schema-${suffix}` } });
    userId = user.id;
    const pet = await prisma.pet.create({
      data: { ownerId: userId, slug: `a2b-schema-${suffix}`, name: "约束测试宠物", species: "猫", profile: {}, publicPrefs: {} },
    });
    petId = pet.id;
    const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId: userId, petId, priceCents: 2990 } });
    orderId = order.id;
    subjectId = randomUUID();
    await prisma.integrationSubject.create({
      data: {
        id: subjectId,
        projectId: `schema-test-${suffix}`,
        externalSubjectId: `external-${suffix}`,
        localUserId: userId,
      },
    });
  });

  it("keeps one active payment per business order, including UNKNOWN", async () => {
    const first = await createPayment(randomUUID());
    await expect(createPayment(randomUUID())).rejects.toMatchObject({ code: "P2002" });
    await prisma.paymentOrder.update({ where: { id: first.id }, data: { status: "UNKNOWN" } });
    await expect(createPayment(randomUUID())).rejects.toMatchObject({ code: "P2002" });
    await prisma.paymentOrder.update({ where: { id: first.id }, data: { status: "CLOSED" } });
    await expect(createPayment(randomUUID())).resolves.toMatchObject({ status: "CREATING" });
    // Leave the fixture with no active payment for the next assertion in this
    // file; the production uniqueness rule itself was asserted above.
    await prisma.paymentOrder.updateMany({ where: { projectId: `schema-test-${suffix}`, businessOrderId: orderId, status: "CREATING" }, data: { status: "CLOSED" } });
  });

  it("requires verified payment evidence for SUCCESS", async () => {
    const id = randomUUID();
    await expect(prisma.paymentOrder.create({
      data: {
        id,
        projectId: `schema-test-${suffix}`,
        requestIdempotencyKey: `success-missing-evidence-${id}`,
        businessOrderId: orderId,
        localUserId: userId,
        subjectRowId: subjectId,
        channelId: "miniapp_bridge",
        amountTotalCents: 2990,
        status: "SUCCESS",
        externalPaymentId: `ext-missing-evidence-${suffix}`,
        mchid: "mchid",
        outTradeNo: `out-missing-${suffix.slice(-16)}`,
        transactionId: `tx-missing-evidence-${suffix}`,
        successTime: new Date(),
      },
    })).rejects.toBeTruthy();
    await expect(prisma.paymentOrder.create({
      data: {
        id: randomUUID(),
        projectId: `schema-test-${suffix}`,
        requestIdempotencyKey: `success-${id}`,
        businessOrderId: orderId,
        localUserId: userId,
        subjectRowId: subjectId,
        channelId: "miniapp_bridge",
        amountTotalCents: 2990,
        status: "SUCCESS",
        externalPaymentId: `ext-success-${suffix}`,
        mchid: "mchid",
        outTradeNo: `out-success-${suffix.slice(-16)}`,
        transactionId: `tx-success-${suffix}`,
        evidenceType: "WECHAT_QUERY_VERIFIED",
        successTime: new Date(),
      },
    })).resolves.toBeTruthy();
  });

  it("allows paidPaymentId to be set once and rejects replacement", async () => {
    const payment = await createPayment(randomUUID(), "CLOSED");
    await prisma.order.update({ where: { id: orderId }, data: { paidPaymentId: payment.id } });
    await expect(prisma.order.update({ where: { id: orderId }, data: { paidPaymentId: randomUUID() } })).rejects.toBeTruthy();
    await expect(prisma.order.update({ where: { id: orderId }, data: { paidPaymentId: null } })).rejects.toBeTruthy();
  });
});

afterAll(async () => {
  // The production trigger intentionally forbids clearing this field. This
  // isolated fixture resets it before deleting its payment row.
  await prisma.$executeRaw`ALTER TABLE "Order" DISABLE TRIGGER order_paid_payment_once`;
  await prisma.order.update({ where: { id: orderId }, data: { paidPaymentId: null } });
  await prisma.$executeRaw`ALTER TABLE "Order" ENABLE TRIGGER order_paid_payment_once`;
  await prisma.businessOutbox.deleteMany({ where: { projectId: `schema-test-${suffix}` } });
  await prisma.paymentOrder.deleteMany({ where: { projectId: `schema-test-${suffix}` } });
  await prisma.authIntent.deleteMany({ where: { projectId: `schema-test-${suffix}` } });
  await prisma.wechatAccount.deleteMany({ where: { projectId: `schema-test-${suffix}` } });
  await prisma.integrationSubject.deleteMany({ where: { projectId: `schema-test-${suffix}` } });
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (userId) await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});
