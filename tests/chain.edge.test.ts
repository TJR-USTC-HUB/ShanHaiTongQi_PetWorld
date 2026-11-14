import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { acceptFulfillmentReport, assertTasksReadyForCheckout, checkInVisit, draftFulfillmentReport, recheckIssue, verifyTask } from "@/server/orders/fulfillment";
import { classifyLocation } from "@/server/orders/fulfillment";

const suffix = `chain-edge-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let sitterId = "";
let merchantId = "";
let petId = "";
let providerId = "";
let orderId = "";
let visitId = "";
let taskId = "";
let merchantOrderId = "";
let merchantPetId = "";
let merchantProviderId = "";

describe("chain edge cases", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    const merchant = await prisma.user.create({ data: { displayName: `${suffix}-merchant`, phone: `${suffix}-merchant` } });
    ownerId = owner.id; sitterId = sitter.id; merchantId = merchant.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: `${suffix}-pet`, name: "边界猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], latitude: 39.983, longitude: 116.307, serviceRadiusM: 200, demoFlag: true } });
    providerId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED", priceCents: 5_000, pricingSnapshot: { serviceLocation: { latitude: 39.983, longitude: 116.307 }, serviceRadiusM: 200 } } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
    visitId = visit.id;
    const task = await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "WATER", title: "换水", instruction: "提交换水前后照片", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } });
    taskId = task.id;
  });

  it("records all three location outcomes and keeps denied arrival out of service", async () => {
    const locationOrder = { pricingSnapshot: { serviceLocation: { latitude: 39.983, longitude: 116.307 }, serviceRadiusM: 200 }, requestParsed: null } as never;
    expect(classifyLocation(locationOrder, { latitude: 39.983, longitude: 116.307, accuracyM: 10 })).toBe("LOCATION_PLAUSIBLE");
    expect(classifyLocation(locationOrder, { latitude: 39.99, longitude: 116.307, accuracyM: 10 })).toBe("LOCATION_FLAGGED");
    expect(classifyLocation(locationOrder, { denied: true })).toBe("LOCATION_UNVERIFIED");
    const denied = await checkInVisit({ visitId, actorId: sitterId, location: { denied: true }, idempotencyKey: `${suffix}-denied` });
    expect(denied.locationState).toBe("LOCATION_UNVERIFIED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("CONFIRMED");
    expect((await prisma.visitV13.findUniqueOrThrow({ where: { id: visitId } })).checkinLocation).toBeNull();
    const issue = await prisma.issueV13.findFirstOrThrow({ where: { orderId, type: "LOCATION_CONFLICT" } });
    expect(issue.status).toBe("WAITING_RESUBMISSION");
  });

  it("escalates one issue after the third resubmission and preserves notifications", async () => {
    const verification = await verifyTask(taskId, sitterId);
    const issue = await prisma.issueV13.findFirstOrThrow({ where: { orderId, taskId, type: "MISSING_EVIDENCE" } });
    expect(verification.fulfillmentState).toBe("INSUFFICIENT");
    await recheckIssue(issue.id, sitterId);
    await recheckIssue(issue.id, sitterId);
    const escalated = await recheckIssue(issue.id, sitterId) as { status: string };
    expect(escalated.status).toBe("HUMAN_REVIEW");
    const stored = await prisma.issueV13.findUniqueOrThrow({ where: { id: issue.id } });
    expect(stored.resubmissionCount).toBe(3);
    expect(await prisma.notificationV13.count({ where: { issueId: issue.id, priority: "HIGH" } })).toBeGreaterThanOrEqual(1);
  });

  it("rejects a checkout timestamp that precedes task submission", async () => {
    const future = new Date(Date.now() + 60_000);
    await prisma.taskV13.update({ where: { id: taskId }, data: { submittedAt: future } });
    await expect(assertTasksReadyForCheckout(visitId, new Date())).rejects.toMatchObject({ code: "CONFLICT" });
    await prisma.taskV13.update({ where: { id: taskId }, data: { submittedAt: null } });
  });

  it("creates a tool fee for a merchant-owned order, creates a new report version, and never charges twice", async () => {
    const pet = await prisma.pet.create({ data: { ownerId, slug: `${suffix}-merchant-pet`, name: "商家猫", species: "猫", profile: {}, publicPrefs: {} } });
    merchantPetId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: merchantId, type: "business", businessName: "示例商家", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], latitude: 39.983, longitude: 116.307, serviceRadiusM: 5_000, demoFlag: true } });
    merchantProviderId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId: merchantPetId, providerId: merchantProviderId, sitterId: merchantId, source: "MERCHANT_OWNED", status: "SUBMITTED", priceCents: 5_000, pricingSnapshot: { serviceLocation: { latitude: 39.983, longitude: 116.307 }, serviceRadiusM: 5_000 } } });
    merchantOrderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId: merchantOrderId, sitterId: merchantId } });
    await prisma.taskV13.create({ data: { orderId: merchantOrderId, visitId: visit.id, contractVersion: 1, code: "OBSERVE", title: "观察", instruction: "观察记录", requiredEvidence: [], verificationQuestions: [] } });
    const first = await draftFulfillmentReport(merchantOrderId, merchantId);
    const accepted = await acceptFulfillmentReport(first.id, ownerId);
    expect(accepted.status).toBe("ACCEPTED");
    const fee = await prisma.billingEntryV13.findUniqueOrThrow({ where: { orderId_feeType: { orderId: merchantOrderId, feeType: "TOOL_FEE" } } });
    expect(fee.state).toBe("SIMULATED");
    expect(fee.platformFeeCents).toBe(200);
    expect(await prisma.billingEntryV13.count({ where: { orderId: merchantOrderId } })).toBe(1);
    await acceptFulfillmentReport(first.id, ownerId);
    expect(await prisma.billingEntryV13.count({ where: { orderId: merchantOrderId } })).toBe(1);
    const second = await draftFulfillmentReport(merchantOrderId, merchantId);
    expect(second.version).toBe(2);
  });
});

afterAll(async () => {
  for (const id of [orderId, merchantOrderId]) if (id) {
    await prisma.captureTokenV13.deleteMany({ where: { orderId: id } });
    await prisma.order.delete({ where: { id } }).catch(() => undefined);
  }
  for (const id of [providerId, merchantProviderId]) if (id) await prisma.providerProfile.delete({ where: { id } }).catch(() => undefined);
  for (const id of [petId, merchantPetId]) if (id) await prisma.pet.delete({ where: { id } }).catch(() => undefined);
  for (const id of [ownerId, sitterId, merchantId]) if (id) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});
