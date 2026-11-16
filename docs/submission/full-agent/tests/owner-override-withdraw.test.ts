import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { checkInVisit, draftFulfillmentReport, issueCaptureToken, ownerConfirmTask, submitTaskData, submitTaskEvidence, withdrawEvidence } from "@/server/orders/fulfillment";

const suffix = `override-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = ""; let sitterId = ""; let orderId = ""; let visitId = ""; let taskId = "";
const png = () => sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 230, g: 210, b: 190 } } }).png().toBuffer();

describe("主人确认（以主人为准）与服务方撤销照片", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    ownerId = owner.id; sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "确认猫", species: "猫", profile: {}, publicPrefs: {} } });
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000 } });
    const order = await prisma.order.create({ data: { ownerId, petId: pet.id, providerId: provider.id, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } });
    orderId = order.id;
    visitId = (await prisma.visitV13.create({ data: { orderId, sitterId } })).id;
    taskId = (await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] } })).id;
    await prisma.careContractV13.create({ data: { orderId, version: 1, content: { tasks: [{ code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] }] }, requiredEvidence: ["SINGLE"], verificationQuestions: [], contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE" } });
    await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });
  });

  it("服务方可以撤销已上传的照片，任务回到待提交；主人不能撤销", async () => {
    const token = await issueCaptureToken({ taskId, actorId: sitterId });
    const { evidence } = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await png(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: token.token, idempotencyKey: `${suffix}-photo-1` });
    expect(await prisma.evidenceV13.count({ where: { taskId } })).toBe(1);
    await expect(withdrawEvidence({ evidenceId: evidence.id, actorId: ownerId })).rejects.toThrow();
    const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
    expect(existsSync(path.resolve(root, evidence.originalObjectKey))).toBe(true);
    await withdrawEvidence({ evidenceId: evidence.id, actorId: sitterId });
    // 记录和文件（原图、预览图）都被物理删除
    expect(existsSync(path.resolve(root, evidence.originalObjectKey))).toBe(false);
    expect(existsSync(path.resolve(root, evidence.previewObjectKey))).toBe(false);
    expect(await prisma.evidenceV13.count({ where: { taskId } })).toBe(0);
    const task = await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } });
    expect(task.status).toBe("PENDING"); expect(task.fulfillmentState).toBe("SELF_REPORTED");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "EVIDENCE_WITHDRAWN" } })).toBe(1);
    // 撤销后可以重新上传
    const again = await issueCaptureToken({ taskId, actorId: sitterId });
    await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await png(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: again.token, idempotencyKey: `${suffix}-photo-2` });
    expect(await prisma.evidenceV13.count({ where: { taskId } })).toBe(1);
  });

  it("AI 核验与填写不一致时，主人可以确认通过，以主人为准；报告里显示主人已确认", async () => {
    await submitTaskData({ taskId, actorId: sitterId, amountG: 99, idempotencyKey: `${suffix}-data` });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("INCONSISTENT");
    expect(await prisma.issueV13.count({ where: { taskId, status: { not: "RESOLVED" } } })).toBeGreaterThan(0);
    await expect(ownerConfirmTask({ taskId, ownerId: sitterId, note: "我看了" })).rejects.toThrow(); // 只有订单主人
    await ownerConfirmTask({ taskId, ownerId, note: "我看了照片，没问题" });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    expect(await prisma.issueV13.count({ where: { taskId, status: { not: "RESOLVED" } } })).toBe(0);
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "OWNER_CONFIRMED_TASK" } })).toBe(1);
    // 主人确认后服务方再提交/重新核验，不会把主人的确认覆盖回“证据不足/不一致”
    await submitTaskData({ taskId, actorId: sitterId, amountG: 88, idempotencyKey: `${suffix}-data-again` });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    const report = await draftFulfillmentReport(orderId, ownerId);
    const item = (report.snapshot as { items: Array<{ taskId: string; fulfillmentState: string }> }).items.find((entry) => entry.taskId === taskId);
    expect(item?.fulfillmentState).toBe("HUMAN_CONFIRMED");
    // 重复确认不报错也不重复留痕
    await ownerConfirmTask({ taskId, ownerId, note: "再点一次" });
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "OWNER_CONFIRMED_TASK" } })).toBe(1);
    expect(await prisma.issueV13.findFirst({ where: { taskId }, select: { resolution: true } })).toMatchObject({ resolution: { ownerOverride: true, note: "我看了照片，没问题" } });
  });

  afterAll(async () => { await prisma.order.deleteMany({ where: { id: orderId } }); await prisma.pet.deleteMany({ where: { ownerId } }); await prisma.providerProfile.deleteMany({ where: { userId: sitterId } }); await prisma.user.deleteMany({ where: { id: { in: [ownerId, sitterId] } } }); });
});
