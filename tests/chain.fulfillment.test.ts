import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { getProductOrder } from "@/server/orders/product-system";
import {
  acceptFulfillmentReport,
  checkInVisit,
  draftFulfillmentReport,
  issueCaptureToken,
  submitTaskData,
  submitTaskEvidence,
  validateFulfillmentReportSnapshot,
  verifyTask,
  reportLocationIssue,
} from "@/server/orders/fulfillment";
import { getEvidenceForActor, getLatestFulfillmentReport, getTaskVerification } from "@/server/orders/fulfillment";

const suffix = `chain-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let sitterId = "";
let otherUserId = "";
let petId = "";
let providerId = "";
let orderId = "";
let visitId = "";
let waterTaskId = "";
let feedTaskId = "";
let questionTaskId = "";
let observeTaskId = "";

async function image(background = { r: 180, g: 220, b: 240 }) {
  return sharp({ create: { width: 20, height: 20, channels: 3, background } }).png().toBuffer();
}

describe("chain fulfillment rules and records", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    const other = await prisma.user.create({ data: { displayName: `${suffix}-other`, phone: `${suffix}-other` } });
    ownerId = owner.id; sitterId = sitter.id; otherUserId = other.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "团子", species: "猫", profile: { catCount: 1 }, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", businessName: "示例照护者", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], latitude: 39.983, longitude: 116.307, serviceRadiusM: 5_000, demoFlag: true } });
    providerId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED", priceCents: 4_500, addressRef: "address-ref-private", pricingSnapshot: { serviceLocation: { latitude: 39.983, longitude: 116.307 }, serviceRadiusM: 5_000 } } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
    visitId = visit.id;
    const [water, feed, question, observe] = await Promise.all([
      prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "WATER", title: "换水", instruction: "按方案换水", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } }),
      prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "FEED", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] } }),
      prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "OBSERVE_QUESTION", title: "核验题", instruction: "观察记录", requiredEvidence: [], verificationQuestions: [{ id: "cat-count", expectedAnswer: 1, expectedSource: { field: "catCount", recordId: petId } }] } }),
      prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "OBSERVE", title: "观察", instruction: "观察并记录", requiredEvidence: [], verificationQuestions: [] } }),
    ]);
    waterTaskId = water.id; feedTaskId = feed.id; questionTaskId = question.id; observeTaskId = observe.id;
    await prisma.careContractV13.create({ data: { orderId, version: 1, content: { tasks: [] }, requiredEvidence: [], verificationQuestions: [], contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE" } });
  });

  it("writes a versioned verification for each rule outcome", async () => {
    await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.983, longitude: 116.307, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });
    const missing = await verifyTask(waterTaskId, sitterId);
    expect(missing.fulfillmentState).toBe("INSUFFICIENT");
    expect((await prisma.verificationV13.findUnique({ where: { id: missing.id } }))?.ruleFindings).toContain("MISSING_EVIDENCE");
    const photo = await image({ r: 180, g: 220, b: 240 });
    const beforeToken = await issueCaptureToken({ taskId: waterTaskId, actorId: sitterId });
    await submitTaskEvidence({ taskId: waterTaskId, actorId: sitterId, buffer: photo, mimeType: "image/png", evidenceRole: "BEFORE", captureToken: beforeToken.token, idempotencyKey: `${suffix}-water-before` });
    const stillMissing = await verifyTask(waterTaskId, sitterId);
    expect(stillMissing.fulfillmentState).toBe("INSUFFICIENT");
    expect(stillMissing.id).not.toBe(missing.id);
    const issueCountBeforeReplay = await prisma.issueV13.count({ where: { orderId, taskId: waterTaskId, type: "MISSING_EVIDENCE" } });
    const notificationCountBeforeReplay = await prisma.notificationV13.count({ where: { orderId, type: "EVIDENCE_FIX_REQUIRED" } });
    const replay = await verifyTask(waterTaskId, sitterId);
    expect(replay.id).toBe(stillMissing.id);
    expect(await prisma.issueV13.count({ where: { orderId, taskId: waterTaskId, type: "MISSING_EVIDENCE" } })).toBe(issueCountBeforeReplay);
    expect(await prisma.notificationV13.count({ where: { orderId, type: "EVIDENCE_FIX_REQUIRED" } })).toBe(notificationCountBeforeReplay);
    await submitTaskData({ taskId: feedTaskId, actorId: sitterId, amountG: 30, idempotencyKey: `${suffix}-feed-data` });
    const wrongAmount = await prisma.verificationV13.findFirstOrThrow({ where: { taskId: feedTaskId }, orderBy: { createdAt: "desc" } });
    expect(wrongAmount.fulfillmentState).toBe("INCONSISTENT");
    expect(wrongAmount.ruleFindings).toContain("VALUE_MISMATCH");
    await submitTaskData({ taskId: questionTaskId, actorId: sitterId, answers: { "cat-count": 2 }, idempotencyKey: `${suffix}-question-data` });
    const wrongAnswer = await prisma.verificationV13.findFirstOrThrow({ where: { taskId: questionTaskId }, orderBy: { createdAt: "desc" } });
    expect(wrongAnswer.fulfillmentState).toBe("INCONSISTENT");
    expect(wrongAnswer.ruleFindings).toContain("ANSWER_MISMATCH");
    await submitTaskData({ taskId: questionTaskId, actorId: sitterId, answers: {}, idempotencyKey: `${suffix}-question-missing` });
    const missingAnswer = await prisma.verificationV13.findFirstOrThrow({ where: { taskId: questionTaskId }, orderBy: { createdAt: "desc" } });
    expect(missingAnswer.fulfillmentState).toBe("INSUFFICIENT");
    expect(missingAnswer.ruleFindings).toContain("ANSWER_MISSING");
    await submitTaskData({ taskId: observeTaskId, actorId: sitterId, observation: "发现呕吐，需要人工确认", idempotencyKey: `${suffix}-observe-data` });
    const safety = await prisma.verificationV13.findFirstOrThrow({ where: { taskId: observeTaskId }, orderBy: { createdAt: "desc" } });
    expect(safety.fulfillmentState).toBe("HUMAN_REVIEW");
    const notification = await prisma.notificationV13.findFirstOrThrow({ where: { orderId, type: "PET_SAFETY_CONCERN" } });
    expect(notification.userId).toBe(ownerId);
    expect(await prisma.issueV13.count({ where: { orderId, type: "PET_SAFETY_CONCERN" } })).toBe(1);
    const submissionKey = `${suffix}-observe-idempotent`;
    const firstSubmission = await submitTaskData({ taskId: observeTaskId, actorId: sitterId, observation: "无异常", idempotencyKey: submissionKey });
    const replaySubmission = await submitTaskData({ taskId: observeTaskId, actorId: sitterId, observation: "无异常", idempotencyKey: submissionKey });
    expect(replaySubmission.task.id).toBe(firstSubmission.task.id);
    expect(replaySubmission.verification?.id).toBe(firstSubmission.verification?.id);
    expect(await prisma.orderEventV13.count({ where: { orderId, idempotencyKey: `task-submission:${observeTaskId}:${submissionKey}` } })).toBe(1);
  });

  it("marks evidence received outside the visit window as a time conflict", async () => {
    const prior = await prisma.visitV13.findUniqueOrThrow({ where: { id: visitId }, select: { checkoutAt: true } });
    await prisma.visitV13.update({ where: { id: visitId }, data: { checkoutAt: new Date(Date.now() - 1_000) } });
    const token = await issueCaptureToken({ taskId: waterTaskId, actorId: sitterId });
    await submitTaskEvidence({ taskId: waterTaskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "AFTER", captureToken: token.token, idempotencyKey: `${suffix}-water-after-outside-window` });
    const result = await verifyTask(waterTaskId, sitterId);
    expect(result.fulfillmentState).toBe("INCONSISTENT");
    expect(result.ruleFindings).toContain("EVIDENCE_TIME_CONFLICT");
    await prisma.visitV13.update({ where: { id: visitId }, data: { checkoutAt: prior.checkoutAt } });
  });

  it("keeps a concurrent replay to one issue and one owner notification", async () => {
    await Promise.all([
      reportLocationIssue({ visitId, actorId: sitterId, phase: "depart", state: "LOCATION_FLAGGED" }),
      reportLocationIssue({ visitId, actorId: sitterId, phase: "depart", state: "LOCATION_FLAGGED" }),
    ]);
    const events = await prisma.orderEventV13.findMany({ where: { orderId, idempotencyKey: `location-issue:depart:${visitId}:LOCATION_FLAGGED` } });
    expect(events).toHaveLength(1);
    const issues = await prisma.issueV13.findMany({ where: { orderId, type: "LOCATION_CONFLICT", reason: { contains: "偏离" } } });
    expect(issues).toHaveLength(1);
    expect(await prisma.notificationV13.count({ where: { issueId: issues[0]?.id } })).toBe(1);
  });

  it("marks the same image across tasks and keeps idempotent uploads", async () => {
    const photo = await image({ r: 240, g: 180, b: 160 });
    const feedToken = await issueCaptureToken({ taskId: feedTaskId, actorId: sitterId });
    const first = await submitTaskEvidence({ taskId: feedTaskId, actorId: sitterId, buffer: photo, mimeType: "image/png", evidenceRole: "SINGLE", captureToken: feedToken.token, idempotencyKey: `${suffix}-same-image-feed` });
    const retry = await submitTaskEvidence({ taskId: feedTaskId, actorId: sitterId, buffer: photo, mimeType: "image/png", evidenceRole: "SINGLE", idempotencyKey: `${suffix}-same-image-feed` });
    const waterToken = await issueCaptureToken({ taskId: waterTaskId, actorId: sitterId });
    const second = await submitTaskEvidence({ taskId: waterTaskId, actorId: sitterId, buffer: photo, mimeType: "image/png", evidenceRole: "AFTER", captureToken: waterToken.token, idempotencyKey: `${suffix}-same-image-water` });
    expect(retry.evidence.id).toBe(first.evidence.id);
    expect(second.evidence.id).not.toBe(first.evidence.id);
    expect(second.evidence.duplicateFlag).toBe(true);
    expect(second.evidence.duplicateOfId).toBe(first.evidence.id);
    expect(await prisma.issueV13.count({ where: { orderId, type: "DUPLICATE_MEDIA" } })).toBeGreaterThanOrEqual(1);
    expect(await prisma.evidenceV13.count({ where: { taskId: feedTaskId, idempotencyKey: `${suffix}-same-image-feed` } })).toBe(1);
  });

  it("rejects expired, cross-task and wrong-actor capture credentials", async () => {
    const expired = await issueCaptureToken({ taskId: feedTaskId, actorId: sitterId, ttlSeconds: -1 });
    await expect(submitTaskEvidence({ taskId: feedTaskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: expired.token, idempotencyKey: `${suffix}-expired` })).rejects.toMatchObject({ code: "CONFLICT" });
    const otherTask = await issueCaptureToken({ taskId: waterTaskId, actorId: sitterId });
    await expect(submitTaskEvidence({ taskId: feedTaskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: otherTask.token, idempotencyKey: `${suffix}-cross-task` })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(issueCaptureToken({ taskId: feedTaskId, actorId: otherUserId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const valid = await issueCaptureToken({ taskId: feedTaskId, actorId: sitterId });
    const first = await submitTaskEvidence({ taskId: feedTaskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: valid.token, idempotencyKey: `${suffix}-token-replay` });
    const replay = await submitTaskEvidence({ taskId: feedTaskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: valid.token, idempotencyKey: `${suffix}-token-replay` });
    expect(replay.evidence.id).toBe(first.evidence.id);
    expect(await prisma.evidenceV13.count({ where: { taskId: feedTaskId, idempotencyKey: `${suffix}-token-replay` } })).toBe(1);
  });

  it("keeps unresolved issues visible in the report and validates references", async () => {
    const report = await draftFulfillmentReport(orderId, sitterId);
    const snapshot = report.snapshot as { items: Array<{ fulfillmentState: string }>; orderId: string; contractVersion: number; state: "DRAFT"; generatedAt: string };
    expect(snapshot.items.some((item) => item.fulfillmentState !== "EVIDENCE_SUPPORTED")).toBe(true);
    await expect(validateFulfillmentReportSnapshot(orderId, { ...snapshot, items: [{ ...snapshot.items[0], evidenceIds: ["missing-evidence"] }] })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("hides the address before acceptance and audits provider access after acceptance", async () => {
    const pending = await prisma.order.update({ where: { id: orderId }, data: { status: "PROVIDER_PENDING" } });
    const before = await getProductOrder(orderId, sitterId);
    expect(before.addressRef).toBeNull();
    await prisma.order.update({ where: { id: pending.id }, data: { status: "CONFIRMED" } });
    const after = await getProductOrder(orderId, sitterId);
    expect(after.addressRef).toBe("address-ref-private");
    expect(await prisma.auditLog.count({ where: { actorId: sitterId, action: "read_order_address", resourceId: orderId } })).toBe(1);
  });

  it("rejects foreign reads and does not let a cancelled order create billing", async () => {
    await expect(getProductOrder(orderId, otherUserId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getEvidenceForActor("missing-evidence", otherUserId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getTaskVerification(waterTaskId, otherUserId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getLatestFulfillmentReport(orderId, otherUserId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const cancelled = await prisma.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
    const report = await prisma.reportV13.findFirst({ where: { orderId }, orderBy: { version: "desc" } });
    if (report?.status !== "ACCEPTED") {
      const draft = report ?? await draftFulfillmentReport(cancelled.id, sitterId);
      await expect(acceptFulfillmentReport(draft.id, ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(await prisma.billingEntryV13.count({ where: { orderId } })).toBe(0);
  });
});

afterAll(async () => {
  if (orderId) {
    await prisma.captureTokenV13.deleteMany({ where: { orderId } });
    await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  }
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  for (const id of [ownerId, sitterId, otherUserId]) if (id) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});
