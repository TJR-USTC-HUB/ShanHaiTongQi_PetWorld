import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { executeAdminTaskReverify, readAdminTaskReverify } from "@/server/admin/task-reverify";
import {
  acceptFulfillmentReport,
  checkInVisit,
  draftFulfillmentReport,
  getLatestFulfillmentReport,
  issueCaptureToken,
  ownerConfirmTask,
  submitTaskEvidence,
  verifyTaskForAdmin,
  withdrawEvidence,
} from "@/server/orders/fulfillment";
import { getProductOrder } from "@/server/orders/product-system";
import { buildOrderProgress } from "@/server/orders/progress";

const suffix = `reverify-dom-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let ownerId = "";
let sitterId = "";
let petId = "";
let providerId = "";
let orderId = "";
let otherOrderId = "";
let visitId = "";
let taskId = "";
let superAdminId = "";
let supportAdminId = "";
let reviewerAdminId = "";
let disabledAdminId = "";
let seq = 0;

function key(tag: string) {
  seq += 1;
  return `${suffix}-${tag}-${seq}`.slice(0, 90);
}

async function png(background: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 16, height: 16, channels: 3, background } }).png().toBuffer();
}

describe("P1 canonical verifyTaskForAdmin & report acceptance boundaries (unmocked real DB)", () => {
  beforeAll(async () => {
    const [owner, sitter, superAdmin, supportAdmin, reviewerAdmin, disabledAdmin] = await Promise.all([
      prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } }),
      prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-super`, passwordHash: "x", displayName: "Super", role: "SUPER", status: "ACTIVE" } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-support`, passwordHash: "x", displayName: "Support", role: "SUPPORT", status: "ACTIVE" } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-reviewer`, passwordHash: "x", displayName: "Reviewer", role: "REVIEWER", status: "ACTIVE" } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-disabled`, passwordHash: "x", displayName: "Disabled", role: "SUPER", status: "DISABLED" } }),
    ]);
    ownerId = owner.id;
    sitterId = sitter.id;
    superAdminId = superAdmin.id;
    supportAdminId = supportAdmin.id;
    reviewerAdminId = reviewerAdmin.id;
    disabledAdminId = disabledAdmin.id;

    const pet = await prisma.pet.create({ data: { ownerId, slug: `${suffix}-pet`, name: "重验猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({
      data: {
        userId: sitterId, type: "individual", businessName: "核验宠托师",
        serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
        priceText: "示例", bio: suffix, status: "approved", isListed: true,
        latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000,
      },
    });
    providerId = provider.id;

    const order = await prisma.order.create({
      data: {
        ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED",
        status: "CONFIRMED", priceCents: 6_000,
        pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
      },
    });
    orderId = order.id;

    const otherOrder = await prisma.order.create({
      data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS" },
    });
    otherOrderId = otherOrder.id;

    const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
    visitId = visit.id;
    const task = await prisma.taskV13.create({
      data: {
        orderId, visitId, contractVersion: 1, code: "FEED", title: "按约定喂食",
        instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [],
      },
    });
    taskId = task.id;
    await prisma.careContractV13.create({
      data: {
        orderId, version: 1,
        content: { tasks: [{ code: "FEED", title: "按约定喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] }] },
        requiredEvidence: ["SINGLE"], verificationQuestions: [],
        contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE",
      },
    });
    await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });
  });

  it("enforces admin role, disabled account, cross-order, order state, HUMAN_CONFIRMED, and input rules directly in verifyTaskForAdmin", async () => {
    await expect(verifyTaskForAdmin({ taskId, orderId, adminId: reviewerAdminId, reason: "权限边界测试", requestKey: key("rev") })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(verifyTaskForAdmin({ taskId, orderId, adminId: disabledAdminId, reason: "停用账号测试", requestKey: key("dis") })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(verifyTaskForAdmin({ taskId, orderId: otherOrderId, adminId: superAdminId, reason: "跨订单拒绝", requestKey: key("cross") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(verifyTaskForAdmin({ taskId, orderId, adminId: superAdminId, reason: "太短", requestKey: key("short") })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(verifyTaskForAdmin({ taskId, orderId, adminId: superAdminId, reason: "非法请求编号", requestKey: "bad" })).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await prisma.order.update({ where: { id: orderId }, data: { status: "CONFIRMED" } });
    try {
      await expect(verifyTaskForAdmin({ taskId, orderId, adminId: superAdminId, reason: "未开始不能重验", requestKey: key("conf") })).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    }

    await prisma.taskV13.update({ where: { id: taskId }, data: { fulfillmentState: "HUMAN_CONFIRMED" } });
    try {
      await expect(verifyTaskForAdmin({ taskId, orderId, adminId: supportAdminId, reason: "不能覆盖主人确认", requestKey: key("hc") })).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await prisma.taskV13.update({ where: { id: taskId }, data: { fulfillmentState: "SELF_REPORTED" } });
    }
  });

  it("runs real admin reverify end-to-end: creates versioned verification, atomic issue, admin event, replay safety, and owner/sitter parity", async () => {
    const firstKey = key("real-insufficient");
    const first = await executeAdminTaskReverify({
      adminId: supportAdminId,
      orderId,
      taskId,
      reason: "检查缺图状态并开出补正待办",
      requestKey: firstKey,
    });
    expect(first.replay).toBe(false);
    expect(first.verification.version).toBe(1);
    expect(first.verification.fulfillmentState).toBe("INSUFFICIENT");

    const openedIssue = await prisma.issueV13.findFirstOrThrow({ where: { taskId, parentVerificationId: first.verification.id } });
    expect(openedIssue.status).toBe("WAITING_RESUBMISSION");

    // Exact same key replays cleanly without bumping version or duplicating issues.
    const replayed = await executeAdminTaskReverify({
      adminId: supportAdminId,
      orderId,
      taskId,
      reason: "检查缺图状态并开出补正待办",
      requestKey: firstKey,
    });
    expect(replayed.replay).toBe(true);
    expect(replayed.verification.id).toBe(first.verification.id);
    expect(await prisma.verificationV13.count({ where: { taskId } })).toBe(1);
    expect(await prisma.issueV13.count({ where: { taskId, parentVerificationId: first.verification.id } })).toBe(1);

    // Owner and sitter both see the admin-triggered event with actorType=ADMIN and the same verification version.
    const ownerView = await getProductOrder(orderId, ownerId);
    const sitterView = await getProductOrder(orderId, sitterId);
    const adminEvent = ownerView.eventsV13.find((e) => e.eventType === "TASK_VERIFIED" && JSON.stringify(e.payload).includes(first.verification.id));
    expect(adminEvent?.actorType).toBe("ADMIN");
    expect(sitterView.visitsV13[0]?.tasks[0]?.verifications[0]?.id).toBe(first.verification.id);
    expect(buildOrderProgress(ownerView).nextAction).toBe("补充材料后重新提交");
    expect(buildOrderProgress(sitterView).nextAction).toBe("补充材料后重新提交");

    // Draft report while still IN_PROGRESS MUST NOT be accepted early.
    const earlyDraft = await draftFulfillmentReport(orderId, sitterId);
    await expect(acceptFulfillmentReport(earlyDraft.id, ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("IN_PROGRESS");

    // Sitter uploads photo (defer verification so admin reverify is what produces v2) and withdraws a bad photo first.
    const tok1 = await issueCaptureToken({ taskId, actorId: sitterId });
    const bad = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await png({ r: 220, g: 180, b: 160 }), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: tok1.token, idempotencyKey: `${suffix}-bad-photo`, deferVerification: true });
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    const reportWithBadPhoto = await draftFulfillmentReport(orderId, sitterId);
    await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    await withdrawEvidence({ evidenceId: bad.evidence.id, actorId: sitterId, reason: "拍糊了重新补拍" });

    // Even after transitioning to SUBMITTED, the old draft referencing the withdrawn photo cannot be accepted.
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    await expect(acceptFulfillmentReport(reportWithBadPhoto.id, ownerId)).rejects.toMatchObject({ code: "CONFLICT" });

    // 补齐 fixture：签退已真实发生，签到/签退任务可由真实 visit 记录满足；重新上传清晰照片并把任务标记为已提交后再核验通过，
    // 只有这样其余任务才真正完成，报告才可能被验收。
    await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    const tok2 = await issueCaptureToken({ taskId, actorId: sitterId });
    await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await png({ r: 160, g: 220, b: 190 }), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: tok2.token, idempotencyKey: `${suffix}-good-photo`, deferVerification: true });
    await prisma.taskV13.update({ where: { id: taskId }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { amountG: 40 } } });
    await prisma.visitV13.update({ where: { id: visitId }, data: { checkoutAt: new Date(), checkoutState: "LOCATION_PLAUSIBLE" } });
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    const preReverifyDraft = await draftFulfillmentReport(orderId, sitterId);

    const second = await executeAdminTaskReverify({
      adminId: superAdminId,
      orderId,
      taskId,
      reason: "补图完成后由后台触发重验",
      requestKey: key("real-pass"),
    });
    expect(second.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(second.verification.version).toBeGreaterThan(first.verification.version);
    expect((await prisma.issueV13.findUniqueOrThrow({ where: { id: openedIssue.id } })).status).toBe("RESOLVED");

    // Stale draft referencing pre-reverify verification cannot be accepted; reading latest report generates fresh version.
    await expect(acceptFulfillmentReport(preReverifyDraft.id, ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    const refreshedReport = await getLatestFulfillmentReport(orderId, ownerId);
    expect(refreshedReport).toBeTruthy();
    expect(refreshedReport!.version).toBeGreaterThan(preReverifyDraft.version);
    expect(JSON.stringify(refreshedReport!.snapshot)).toContain(second.verification.id);

    // Accepting the fresh report succeeds and blocks further admin reverification.
    const accepted = await acceptFulfillmentReport(refreshedReport!.id, ownerId);
    expect(accepted.status).toBe("ACCEPTED");
    const postAcceptRead = await readAdminTaskReverify(superAdminId, orderId, taskId);
    expect(postAcceptRead.canReverify).toBe(false);
    await expect(verifyTaskForAdmin({ taskId, orderId, adminId: superAdminId, reason: "已验收后不能重验", requestKey: key("after-acc") })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("blocks admin reverify when an accepted report exists even if order status is manually still ACCEPTANCE_PENDING", async () => {
    const tempOrder = await prisma.order.create({
      data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "ACCEPTANCE_PENDING" },
    });
    try {
      const v = await prisma.visitV13.create({ data: { orderId: tempOrder.id, sitterId } });
      const t = await prisma.taskV13.create({ data: { orderId: tempOrder.id, visitId: v.id, contractVersion: 1, code: "WATER", title: "换水", instruction: "换水", requiredEvidence: [], verificationQuestions: [] } });
      await prisma.reportV13.create({ data: { orderId: tempOrder.id, contractVersion: 1, version: 1, status: "ACCEPTED", acceptedBy: ownerId, acceptedAt: new Date(), snapshot: { orderId: tempOrder.id, contractVersion: 1, items: [], state: "ACCEPTED", generatedAt: new Date().toISOString() } } });
      await expect(verifyTaskForAdmin({ taskId: t.id, orderId: tempOrder.id, adminId: superAdminId, reason: "已有已验收报告", requestKey: key("acc-rep") })).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await prisma.order.delete({ where: { id: tempOrder.id } }).catch(() => undefined);
    }
  });

  it("also keeps ownerConfirmTask protected from subsequent verifyTaskForAdmin", async () => {
    const tempOrder = await prisma.order.create({
      data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS" },
    });
    try {
      const v = await prisma.visitV13.create({ data: { orderId: tempOrder.id, sitterId } });
      const t = await prisma.taskV13.create({ data: { orderId: tempOrder.id, visitId: v.id, contractVersion: 1, code: "OBS", title: "观察", instruction: "观察", requiredEvidence: [], verificationQuestions: [], status: "SUBMITTED", submittedAt: new Date() } });
      await ownerConfirmTask({ taskId: t.id, ownerId, note: "主人已看过" });
      await expect(verifyTaskForAdmin({ taskId: t.id, orderId: tempOrder.id, adminId: superAdminId, reason: "主人确认后不能重验", requestKey: key("owner-ok") })).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await prisma.order.delete({ where: { id: tempOrder.id } }).catch(() => undefined);
    }
  });
});

afterAll(async () => {
  for (const id of [orderId, otherOrderId]) if (id) {
    await prisma.captureTokenV13.deleteMany({ where: { orderId: id } });
    await prisma.order.delete({ where: { id } }).catch(() => undefined);
  }
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  for (const id of [ownerId, sitterId]) if (id) await prisma.user.delete({ where: { id } }).catch(() => undefined);
  const adminIds = [superAdminId, supportAdminId, reviewerAdminId, disabledAdminId].filter(Boolean);
  if (adminIds.length) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: { in: adminIds } } }).catch(() => undefined);
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: adminIds } } }).catch(() => undefined);
    await prisma.adminAccount.deleteMany({ where: { id: { in: adminIds } } }).catch(() => undefined);
  }
});
