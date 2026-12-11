import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "@/server/db";
import {
  acceptFulfillmentReport,
  checkInVisit,
  correctFulfillmentReportForAdmin,
  draftFulfillmentReport,
  getEvidenceForActor,
  supplementTaskEvidenceForAdmin,
  verifyTask,
  withdrawEvidenceForAdmin,
} from "@/server/orders/fulfillment";
import { getProductOrder } from "@/server/orders/product-system";
import { buildOrderProgress } from "@/server/orders/progress";
import {
  getReviewApplication,
  maintainProviderDocumentForAdmin,
  supplementProviderDocumentForAdmin,
} from "@/server/admin/reviews";

const suffix = `p2-admin-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
const createdKeys: string[] = [];

let ownerId = "";
let sitterId = "";
let strangerId = "";
let petId = "";
let providerId = "";
let orderId = "";
let otherOrderId = "";
let visitId = "";
let taskId = "";
let applicationId = "";
let otherApplicationId = "";
let initialDocId = "";
let superAdminId = "";
let supportAdminId = "";
let reviewerAdminId = "";
let disabledAdminId = "";
let seq = 0;

function key(tag: string) {
  seq += 1;
  return `${suffix}-${tag}-${seq}`.slice(0, 96);
}

async function png(background: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 16, height: 16, channels: 3, background } }).png().toBuffer();
}

describe("P2 admin domain write actions (real DB, real files, real audit)", () => {
  beforeAll(async () => {
    const [owner, sitter, stranger, superAdmin, supportAdmin, reviewerAdmin, disabledAdmin] = await Promise.all([
      prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } }),
      prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } }),
      prisma.user.create({ data: { displayName: `${suffix}-stranger`, phone: `${suffix}-stranger` } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-super`, passwordHash: "x", displayName: "Super", role: "SUPER", status: "ACTIVE" } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-support`, passwordHash: "x", displayName: "Support", role: "SUPPORT", status: "ACTIVE" } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-reviewer`, passwordHash: "x", displayName: "Reviewer", role: "REVIEWER", status: "ACTIVE" } }),
      prisma.adminAccount.create({ data: { username: `${suffix}-disabled`, passwordHash: "x", displayName: "Disabled", role: "SUPER", status: "DISABLED" } }),
    ]);
    ownerId = owner.id;
    sitterId = sitter.id;
    strangerId = stranger.id;
    superAdminId = superAdmin.id;
    supportAdminId = supportAdmin.id;
    reviewerAdminId = reviewerAdmin.id;
    disabledAdminId = disabledAdmin.id;

    const pet = await prisma.pet.create({ data: { ownerId, slug: `${suffix}-pet`, name: "P2猫咪", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({
      data: {
        userId: sitterId, type: "individual", businessName: "P2服务方",
        serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
        priceText: "示例", bio: suffix, status: "approved", isListed: true,
        latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000,
      },
    });
    providerId = provider.id;

    const order = await prisma.order.create({
      data: {
        ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED",
        status: "CONFIRMED", priceCents: 6_500,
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
        orderId, visitId, contractVersion: 1, code: "FEED", title: "喂食",
        instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [],
      },
    });
    taskId = task.id;
    await prisma.careContractV13.create({
      data: {
        orderId, version: 1,
        content: { tasks: [{ code: "FEED", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] }] },
        requiredEvidence: ["SINGLE"], verificationQuestions: [],
        contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE",
      },
    });
    await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });

    const app = await prisma.providerApplication.create({
      data: {
        applicantId: sitterId, profileId: providerId,
        serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
        priceText: "50元/次", bio: "两年经验", status: "pending", version: 1,
      },
    });
    applicationId = app.id;
    const otherApp = await prisma.providerApplication.create({
      data: {
        applicantId: ownerId,
        serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
        priceText: "50元/次", bio: "另一申请", status: "pending", version: 1,
      },
    });
    otherApplicationId = otherApp.id;

    const doc = await prisma.providerDocument.create({
      data: {
        applicantId: sitterId,
        providerId,
        applicationId,
        type: "HEALTH_REPORT",
        storageKey: `provider-docs/placeholder-${suffix}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 128,
        sha256: `placeholder-${suffix}`,
        originalName: "initial-health.pdf",
        status: "SUBMITTED",
      },
    });
    initialDocId = doc.id;
    await prisma.providerApplication.update({ where: { id: applicationId }, data: { healthReportMediaId: initialDocId } });
  });

  it("supports admin evidence supplement with role checks, real files, idempotency, conflict 409, and sitter/owner read access", async () => {
    const img1 = await png({ r: 210, g: 190, b: 170 });
    const img2 = await png({ r: 170, g: 210, b: 190 });
    await expect(supplementTaskEvidenceForAdmin({
      orderId, taskId, adminId: reviewerAdminId, buffer: img1, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "审核员不能补交订单材料", requestKey: key("rev-supp"),
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(supplementTaskEvidenceForAdmin({
      orderId, taskId, adminId: disabledAdminId, buffer: img1, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "停用账号不能补交", requestKey: key("dis-supp"),
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(supplementTaskEvidenceForAdmin({
      orderId: otherOrderId, taskId, adminId: supportAdminId, buffer: img1, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "跨订单拒绝", requestKey: key("cross-supp"),
    })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const suppKey = key("supp-ok");
    const first = await supplementTaskEvidenceForAdmin({
      orderId, taskId, adminId: supportAdminId, buffer: img1, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "客服代核并补交主人同意留档照片", requestKey: suppKey,
    });
    expect(first.replay).toBe(false);
    expect(first.evidence.sourceState).toBe("SUPPLEMENTAL_UPLOAD");
    expect(first.evidence.uploaderId).toBe(supportAdminId);
    createdKeys.push(first.evidence.originalObjectKey, first.evidence.previewObjectKey);
    expect(existsSync(path.join(root, first.evidence.originalObjectKey))).toBe(true);
    expect(existsSync(path.join(root, first.evidence.previewObjectKey))).toBe(true);

    // Idempotent replay returns exact same evidence without creating duplicates.
    const replay = await supplementTaskEvidenceForAdmin({
      orderId, taskId, adminId: supportAdminId, buffer: img1, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "客服代核并补交主人同意留档照片", requestKey: suppKey,
    });
    expect(replay.replay).toBe(true);
    expect(replay.evidence.id).toBe(first.evidence.id);

    // Same key with different bytes returns CONFLICT.
    await expect(supplementTaskEvidenceForAdmin({
      orderId, taskId, adminId: supportAdminId, buffer: img2, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "客服代核并补交主人同意留档照片", requestKey: suppKey,
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // Owner and assigned sitter can read the admin-supplemented evidence; stranger cannot.
    expect((await getEvidenceForActor(first.evidence.id, ownerId)).id).toBe(first.evidence.id);
    expect((await getEvidenceForActor(first.evidence.id, sitterId)).id).toBe(first.evidence.id);
    await expect(getEvidenceForActor(first.evidence.id, strangerId)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const audit = await prisma.adminActionLog.findFirst({ where: { adminId: supportAdminId, action: "ADMIN_EVIDENCE_SUPPLEMENTED", targetId: taskId } });
    expect(audit).toBeTruthy();
    const ownerOrder = await getProductOrder(orderId, ownerId);
    expect(ownerOrder.eventsV13.some((e) => e.eventType === "EVIDENCE_SUBMITTED" && e.actorType === "ADMIN")).toBe(true);
  });

  it("supports admin evidence withdrawal preserving original bytes, audit, idempotency, and blocking cross-order", async () => {
    const active = await prisma.evidenceV13.findFirstOrThrow({ where: { taskId, withdrawnAt: null } });
    const bytesBefore = await readFile(path.join(root, active.originalObjectKey));

    await expect(withdrawEvidenceForAdmin({
      orderId: otherOrderId, evidenceId: active.id, adminId: supportAdminId, reason: "跨订单不能撤回", requestKey: key("cross-wd"),
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(withdrawEvidenceForAdmin({
      orderId, evidenceId: active.id, adminId: reviewerAdminId, reason: "审核员无权撤回订单材料", requestKey: key("rev-wd"),
    })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const wd = await withdrawEvidenceForAdmin({
      orderId, evidenceId: active.id, adminId: supportAdminId, reason: "图片含门牌隐私，后台撤回并要求重拍", requestKey: key("wd-ok"),
    });
    expect(wd.replay).toBe(false);
    expect(wd.withdrawnById).toBe(supportAdminId);

    // Original bytes and preview remain intact on disk.
    const bytesAfter = await readFile(path.join(root, active.originalObjectKey));
    expect(bytesAfter.equals(bytesBefore)).toBe(true);
    expect(existsSync(path.join(root, active.previewObjectKey))).toBe(true);

    // Repeating withdrawal is idempotent and keeps original metadata & single event.
    const wdReplay = await withdrawEvidenceForAdmin({
      orderId, evidenceId: active.id, adminId: superAdminId, reason: "另一管理员再次点击", requestKey: key("wd-replay"),
    });
    expect(wdReplay.replay).toBe(true);
    expect(wdReplay.withdrawnById).toBe(supportAdminId);
    expect(wdReplay.withdrawalReason).toContain("门牌隐私");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "EVIDENCE_WITHDRAWN" } })).toBe(1);

    // Owner and sitter both see the withdrawn evidence in withdrawnEvidences and active evidences = 0.
    const ownerOrder = await getProductOrder(orderId, ownerId);
    expect(ownerOrder.visitsV13[0]?.tasks[0]?.evidences).toHaveLength(0);
    expect(ownerOrder.visitsV13[0]?.tasks[0]?.withdrawnEvidences).toHaveLength(1);
    expect(await prisma.adminActionLog.count({ where: { adminId: supportAdminId, action: "ADMIN_EVIDENCE_WITHDRAWN", targetId: active.id } })).toBe(1);
  });

  it("supports admin report new-version correction with CAS version guard, idempotency, and preserves ACCEPTED reports", async () => {
    // Cannot correct before SUBMITTED.
    await expect(correctFulfillmentReportForAdmin({
      orderId, adminId: superAdminId, expectedLatestVersion: 0,
      summary: "尚未签退不应允许更正", reason: "测试状态约束", requestKey: key("rep-early"),
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // 补齐 fixture：签到已真实发生（checkInVisit 在 beforeAll），先把任务材料核验为通过，再把订单推进到待验收。
    const goodImg = await png({ r: 150, g: 220, b: 210 });
    const supp = await supplementTaskEvidenceForAdmin({
      orderId, taskId, adminId: superAdminId, buffer: goodImg, mimeType: "image/png",
      evidenceRole: "SINGLE", reason: "补传清晰照片供验收", requestKey: key("supp-for-rep"),
    });
    createdKeys.push(supp.evidence.originalObjectKey, supp.evidence.previewObjectKey);
    await prisma.taskV13.update({ where: { id: taskId }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { amountG: 40 } } });
    await verifyTask(taskId, sitterId);

    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    const v1 = await draftFulfillmentReport(orderId, sitterId);
    expect(v1.version).toBe(1);

    // Stale expectedLatestVersion fails with 409 CONFLICT.
    await expect(correctFulfillmentReportForAdmin({
      orderId, adminId: superAdminId, expectedLatestVersion: 0,
      summary: "过期版本号更正", reason: "测试并发乐观锁", requestKey: key("rep-stale"),
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // Correct pre-acceptance report creates v2 DRAFT preserving v1.
    const corrKey = key("rep-v2");
    const v2 = await correctFulfillmentReportForAdmin({
      orderId, adminId: superAdminId, expectedLatestVersion: 1,
      summary: "已完成按约定喂食并核对补交图片，待主人最终验收。", reason: "客服核对说明后生成更正摘要", requestKey: corrKey,
    });
    expect(v2.replay).toBe(false);
    expect(v2.report.version).toBe(2);
    expect(v2.report.status).toBe("DRAFT");
    expect(await prisma.reportV13.count({ where: { orderId } })).toBe(2);

    // Same-key replay returns v2; same key with different summary throws 409.
    const v2Replay = await correctFulfillmentReportForAdmin({
      orderId, adminId: superAdminId, expectedLatestVersion: 1,
      summary: "已完成按约定喂食并核对补交图片，待主人最终验收。", reason: "客服核对说明后生成更正摘要", requestKey: corrKey,
    });
    expect(v2Replay.replay).toBe(true);
    expect(v2Replay.report.id).toBe(v2.report.id);
    await expect(correctFulfillmentReportForAdmin({
      orderId, adminId: superAdminId, expectedLatestVersion: 1,
      summary: "不同的摘要内容测试冲突", reason: "客服核对说明后生成更正摘要", requestKey: corrKey,
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // Owner accepts v2; order becomes COMPLETED.
    const accepted = await acceptFulfillmentReport(v2.report.id, ownerId);
    expect(accepted.status).toBe("ACCEPTED");

    // Post-acceptance correction creates v3 DRAFT while keeping v2 ACCEPTED intact & authoritative in progress.
    const v3 = await correctFulfillmentReportForAdmin({
      orderId, adminId: supportAdminId, expectedLatestVersion: 2,
      summary: "售后核查补充备注：已确认喂食与饮水记录完整。", reason: "售后核对后补充新版本说明", requestKey: key("rep-v3"),
    });
    expect(v3.report.version).toBe(3);
    expect(v3.report.status).toBe("DRAFT");
    expect((await prisma.reportV13.findUniqueOrThrow({ where: { id: v2.report.id } })).status).toBe("ACCEPTED");

    const allReports = await prisma.reportV13.findMany({ where: { orderId }, orderBy: { version: "asc" } });
    expect(allReports.map((r) => r.version)).toEqual([1, 2, 3]);

    const progress = buildOrderProgress({
      id: orderId, status: "COMPLETED",
      reportsV13: allReports.map((r) => ({ id: r.id, version: r.version, status: r.status, createdAt: r.createdAt, acceptedAt: r.acceptedAt })),
    });
    const reportNode = progress.nodes.find((n) => n.id === "report");
    expect(reportNode?.state).toBe("done");
    expect(reportNode?.children.some((c) => c.title.includes("v3（更正版）"))).toBe(true);
    expect(progress.nextAction).not.toBe("确认服务报告");
  });

  it("supports provider qualification document maintenance and supplement with role, date, CAS, duplicate, and audit checks", async () => {
    // SUPPORT cannot maintain review documents; REVIEWER/SUPER can.
    await expect(maintainProviderDocumentForAdmin({
      applicationId, documentId: initialDocId, adminId: supportAdminId, status: "ACCEPTED",
      reason: "客服不能修改审核材料", idempotencyKey: key("doc-forbid"),
    })).rejects.toMatchObject({ status: 403 });

    // Cross-application document mismatch fails with 404.
    await expect(maintainProviderDocumentForAdmin({
      applicationId: otherApplicationId, documentId: initialDocId, adminId: reviewerAdminId, status: "ACCEPTED",
      reason: "跨申请拒绝", idempotencyKey: key("doc-cross"),
    })).rejects.toMatchObject({ status: 404 });

    // Invalid date range rejected with 400.
    await expect(maintainProviderDocumentForAdmin({
      applicationId, documentId: initialDocId, adminId: reviewerAdminId, status: "ACCEPTED",
      issuedAt: "2026-12-10T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z",
      reason: "到期早于出具应拒绝", idempotencyKey: key("doc-date"),
    })).rejects.toMatchObject({ status: 400 });

    // Valid maintenance updates status + dates + syncs application health report dates.
    const docKey = key("doc-ok");
    const updated = await maintainProviderDocumentForAdmin({
      applicationId, documentId: initialDocId, adminId: reviewerAdminId,
      status: "ACCEPTED", expectedStatus: "SUBMITTED",
      issuedAt: "2026-11-01T00:00:00.000Z", expiresAt: "2027-11-01T23:59:59.000Z",
      reason: "已核验医院体检报告原件及有效期", idempotencyKey: docKey,
    });
    expect(updated.replayed).toBe(false);
    expect(updated.documents.find((d) => d.id === initialDocId)?.status).toBe("ACCEPTED");
    expect(updated.application.healthReportExpiresAt).toBeTruthy();

    // Exact replay succeeds; stale expectedStatus returns 409 CONFLICT.
    const replayed = await maintainProviderDocumentForAdmin({
      applicationId, documentId: initialDocId, adminId: reviewerAdminId,
      status: "ACCEPTED", expectedStatus: "SUBMITTED",
      issuedAt: "2026-11-01T00:00:00.000Z", expiresAt: "2027-11-01T23:59:59.000Z",
      reason: "已核验医院体检报告原件及有效期", idempotencyKey: docKey,
    });
    expect(replayed.replayed).toBe(true);
    await expect(maintainProviderDocumentForAdmin({
      applicationId, documentId: initialDocId, adminId: reviewerAdminId,
      status: "EXPIRED", expectedStatus: "SUBMITTED",
      reason: "并发过期的预期状态应冲突", idempotencyKey: key("doc-cas"),
    })).rejects.toMatchObject({ status: 409 });

    // Supplement a new qualification document (PDF bytes).
    const pdfBuf = Buffer.from(`%PDF-1.4\n% ${suffix}\n%%EOF\n`, "utf8");
    const suppDocKey = key("doc-supp");
    const supplemented = await supplementProviderDocumentForAdmin({
      applicationId, adminId: superAdminId, type: "EXPERIENCE_PROOF",
      buffer: pdfBuf, mimeType: "application/pdf", originalName: "care-experience.pdf",
      issuedAt: "2026-10-01T00:00:00.000Z", expiresAt: "2028-10-01T00:00:00.000Z",
      reason: "后台补录线下核验过的照护资质证明", idempotencyKey: suppDocKey,
    });
    expect(supplemented.replayed).toBe(false);
    const addedDoc = await prisma.providerDocument.findFirstOrThrow({ where: { applicationId, type: "EXPERIENCE_PROOF" } });
    createdKeys.push(addedDoc.storageKey);
    expect(existsSync(path.join(root, addedDoc.storageKey))).toBe(true);

    // Same-key replay succeeds; new key with identical file bytes returns 409 duplicate conflict.
    const suppReplay = await supplementProviderDocumentForAdmin({
      applicationId, adminId: superAdminId, type: "EXPERIENCE_PROOF",
      buffer: pdfBuf, mimeType: "application/pdf", originalName: "care-experience.pdf",
      issuedAt: "2026-10-01T00:00:00.000Z", expiresAt: "2028-10-01T00:00:00.000Z",
      reason: "后台补录线下核验过的照护资质证明", idempotencyKey: suppDocKey,
    });
    expect(suppReplay.replayed).toBe(true);
    await expect(supplementProviderDocumentForAdmin({
      applicationId, adminId: superAdminId, type: "EXPERIENCE_PROOF",
      buffer: pdfBuf, mimeType: "application/pdf", originalName: "care-experience.pdf",
      reason: "重复文件应拒绝", idempotencyKey: key("doc-dup"),
    })).rejects.toMatchObject({ status: 409 });

    const detail = await getReviewApplication(applicationId);
    expect(detail.documents).toHaveLength(2);
    expect(await prisma.adminActionLog.count({ where: { action: "PROVIDER_DOCUMENT_MAINTAINED", targetId: initialDocId } })).toBe(1);
    expect(await prisma.adminActionLog.count({ where: { action: "PROVIDER_DOCUMENT_SUPPLEMENTED", targetId: addedDoc.id } })).toBe(1);
  });
});

afterAll(async () => {
  for (const rel of createdKeys) await unlink(path.join(root, rel)).catch(() => undefined);
  for (const id of [orderId, otherOrderId]) if (id) {
    await prisma.captureTokenV13.deleteMany({ where: { orderId: id } });
    await prisma.order.delete({ where: { id } }).catch(() => undefined);
  }
  for (const id of [applicationId, otherApplicationId]) if (id) {
    await prisma.providerDocument.deleteMany({ where: { applicationId: id } });
    await prisma.providerApplication.delete({ where: { id } }).catch(() => undefined);
  }
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  for (const id of [ownerId, sitterId, strangerId]) if (id) await prisma.user.delete({ where: { id } }).catch(() => undefined);
  const adminIds = [superAdminId, supportAdminId, reviewerAdminId, disabledAdminId].filter(Boolean);
  if (adminIds.length) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: { in: adminIds } } }).catch(() => undefined);
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: adminIds } } }).catch(() => undefined);
    await prisma.adminAccount.deleteMany({ where: { id: { in: adminIds } } }).catch(() => undefined);
  }
});
