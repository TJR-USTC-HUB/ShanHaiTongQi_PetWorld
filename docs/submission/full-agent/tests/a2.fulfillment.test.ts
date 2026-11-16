import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { checkInVisit, classifyLocation, draftFulfillmentReport, acceptFulfillmentReport, issueCaptureToken, submitTaskData, submitTaskEvidence, verifyTask } from "@/server/orders/fulfillment";

const suffix = `fulfillment-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let sitterId = "";
let petId = "";
let providerId = "";
let orderId = "";
let visitId = "";
let taskId = "";

async function image(background: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 12, height: 12, channels: 3, background } }).png().toBuffer();
}

describe("V1.3 fulfillment verification loop", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    ownerId = owner.id;
    sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "核验猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], demoFlag: true } });
    providerId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
    visitId = visit.id;
    const task = await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } });
    taskId = task.id;
    await prisma.careContractV13.create({ data: { orderId, version: 1, content: { tasks: [{ code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] }] }, requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [], contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE" } });
  });

  it("classifies nearby, denied and distant location states", () => {
    const order = { pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } }, requestParsed: null } as never;
    expect(classifyLocation(order, { latitude: 39.9801, longitude: 116.3001, accuracyM: 10 })).toBe("LOCATION_PLAUSIBLE");
    expect(classifyLocation(order, { latitude: 39.98, longitude: 116.3, denied: true })).toBe("LOCATION_UNVERIFIED");
    expect(classifyLocation(order, { latitude: 39.99, longitude: 116.3, accuracyM: 10 })).toBe("LOCATION_FLAGGED");
  });

  it("does not enter service when the arrival location is unverified", async () => {
    const result = await checkInVisit({ visitId, actorId: sitterId, location: { denied: true }, idempotencyKey: `${suffix}-denied-checkin` });
    expect(result.locationState).toBe("LOCATION_UNVERIFIED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("CONFIRMED");
  });

  it("opens an issue and notification for missing evidence, then resolves it after resubmission", async () => {
    const checkedIn = await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });
    expect(checkedIn.locationState).toBe("LOCATION_PLAUSIBLE");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("IN_PROGRESS");

    const first = await verifyTask(taskId, sitterId);
    expect(first.fulfillmentState).toBe("INSUFFICIENT");
    const issue = await prisma.issueV13.findFirstOrThrow({ where: { orderId, taskId, type: "MISSING_EVIDENCE" } });
    expect(await prisma.notificationV13.count({ where: { orderId, issueId: issue.id, type: "EVIDENCE_FIX_REQUIRED" } })).toBe(1);

    const before = await image({ r: 240, g: 220, b: 180 });
    const after = await image({ r: 180, g: 220, b: 240 });
    const beforeToken = await issueCaptureToken({ taskId, actorId: sitterId });
    await submitTaskEvidence({ taskId, actorId: sitterId, buffer: before, mimeType: "image/png", evidenceRole: "BEFORE", captureToken: beforeToken.token, idempotencyKey: `${suffix}-before` });
    const afterToken = await issueCaptureToken({ taskId, actorId: sitterId });
    const finalEvidence = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: after, mimeType: "image/png", evidenceRole: "AFTER", captureToken: afterToken.token, idempotencyKey: `${suffix}-after` });
    expect(finalEvidence.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect((await prisma.issueV13.findUniqueOrThrow({ where: { id: issue.id } })).status).toBe("RESOLVED");
    expect(await prisma.notificationV13.count({ where: { orderId, issueId: issue.id } })).toBe(1);
  });

  it("accepts a report once, records the service event and simulated billing", async () => {
    await submitTaskData({ taskId, actorId: sitterId, amountG: 40, idempotencyKey: `${suffix}-data` });
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    const draft = await draftFulfillmentReport(orderId, sitterId);
    const accepted = await acceptFulfillmentReport(draft.id, ownerId);
    expect(accepted.status).toBe("ACCEPTED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("COMPLETED");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "REPORT_ACCEPTED" } })).toBe(1);
    expect(await prisma.petEvent.count({ where: { petId, type: "service_completed", refId: orderId } })).toBe(1);
    const fee = await prisma.billingEntryV13.findUniqueOrThrow({ where: { orderId_feeType: { orderId, feeType: "PLATFORM_COMMISSION" } } });
    expect(fee.state).toBe("SIMULATED");
    await acceptFulfillmentReport(draft.id, ownerId);
    expect(await prisma.billingEntryV13.count({ where: { orderId, feeType: "PLATFORM_COMMISSION" } })).toBe(1);
  });
});

afterAll(async () => {
  if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
  if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
});
