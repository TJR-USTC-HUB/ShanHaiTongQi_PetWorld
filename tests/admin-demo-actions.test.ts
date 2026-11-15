import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createProviderApplication } from "@/server/providers";
import { decideReviewApplication } from "@/server/admin/reviews";
import { decideAdminIssue } from "@/server/admin/issues";
import { readDemoOrderStatus, setDemoOrderStatus } from "@/server/admin/order-demo";
import { createComplaint, resolveComplaint } from "@/server/complaints";

const suffix = randomUUID();
const originalDemoMode = process.env.DEMO_MODE;
let adminId = "", ownerId = "", sitterId = "", petId = "", profileId = "", applicationId = "", documentId = "", orderId = "", taskId = "", issueId = "", complaintId = "";
const blank = { profile: false, location: false, pricing: false, health: false, experience: false, history: false };

beforeAll(async () => {
  process.env.DEMO_MODE = "true";
  const [admin, owner, sitter] = await Promise.all([
    prisma.adminAccount.create({ data: { username: `demo-${suffix}`, passwordHash: "test-only", displayName: "路演管理员", role: "SUPER" } }),
    prisma.user.create({ data: { displayName: "路演主人" } }),
    prisma.user.create({ data: { displayName: "路演服务者" } }),
  ]);
  adminId = admin.id; ownerId = owner.id; sitterId = sitter.id;
  const application = await createProviderApplication({ applicantId: sitterId, serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"], priceText: "60 元", bio: "演示申请", linkedPublicPetIds: [] });
  applicationId = application.id; profileId = application.profileId!;
  const pet = await prisma.pet.create({ data: { ownerId, slug: `demo-${suffix}`, name: "小猫", species: "猫", profile: {}, publicPrefs: {} } });
  petId = pet.id;
  const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, sitterId, providerId: profileId, petId, status: "IN_PROGRESS" } });
  orderId = order.id;
  const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
  const task = await prisma.taskV13.create({ data: { orderId, visitId: visit.id, contractVersion: 1, code: "WATER", title: "换水", instruction: "换水", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } });
  taskId = task.id;
  const issue = await prisma.issueV13.create({ data: { orderId, taskId, type: "MISSING_EVIDENCE", severity: "HIGH", status: "OPEN", reason: "待补证" } });
  issueId = issue.id;
});

afterAll(async () => {
  process.env.DEMO_MODE = originalDemoMode;
  if (orderId) await prisma.order.deleteMany({ where: { id: orderId } });
  if (applicationId) await prisma.providerApplication.deleteMany({ where: { id: applicationId } });
  if (documentId) await prisma.providerDocument.deleteMany({ where: { id: documentId } });
  if (profileId) await prisma.providerProfile.deleteMany({ where: { id: profileId } });
  if (petId) await prisma.pet.deleteMany({ where: { id: petId } });
  if (ownerId) await prisma.user.deleteMany({ where: { id: ownerId } });
  if (sitterId) await prisma.user.deleteMany({ where: { id: sitterId } });
  if (adminId) {
    await prisma.adminActionLog.deleteMany({ where: { adminId } });
    await prisma.adminAccount.deleteMany({ where: { id: adminId } });
  }
});

describe("路演超级管理员操作", () => {
  it("不勾清单也能强制通过，缺资料也放行接单，缺项留痕；可改决定", async () => {
    const approved = await decideReviewApplication({ applicationId, adminId, action: "APPROVE", version: 1, checklist: blank, idempotencyKey: randomUUID() });
    expect(approved.application.status).toBe("APPROVED");
    expect(approved.application.missingRequirements.length).toBeGreaterThan(0);
    const listed = await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect(listed.isListed).toBe(true);
    // 强制通过时补上缺的出发点和半径，才能真正被匹配到
    expect(listed.latitude).not.toBeNull(); expect(listed.longitude).not.toBeNull(); expect(listed.serviceRadiusM).toBeGreaterThan(0);
    // 强制通过 = 全能：全部宠物、全国、三类服务
    expect(listed.species).toEqual(["全部"]); expect(listed.districts).toEqual(["全国"]);
    expect([...listed.serviceTypes].sort()).toEqual(["DOG_WALKING", "PET_GROOMING", "PET_HOME_VISIT"]);
    expect(await prisma.providerReviewLog.findFirst({ where: { applicationId }, select: { checklist: true } })).toMatchObject({ checklist: { demoOverride: true } });
    const rejected = await decideReviewApplication({ applicationId, adminId, action: "REJECT", version: 1, checklist: blank, idempotencyKey: randomUUID() });
    expect(rejected.application.status).toBe("REJECTED");
    expect(await prisma.providerReviewLog.count({ where: { applicationId } })).toBe(2);
    expect(await prisma.adminActionLog.count({ where: { adminId, targetId: applicationId } })).toBe(2);
  });

  it("资料齐全但清单未核时，演示强制通过也开放接单", async () => {
    const document = await prisma.providerDocument.create({ data: {
      applicantId: sitterId, applicationId, type: "HEALTH_REPORT", storageKey: `demo-review/${suffix}.pdf`,
      mimeType: "application/pdf", sizeBytes: 10, sha256: randomUUID().replaceAll("-", "").repeat(2), originalName: "demo.pdf",
      issuedAt: new Date("2026-11-01T00:00:00.000Z"), expiresAt: new Date("2027-11-01T00:00:00.000Z"),
    } });
    documentId = document.id;
    await prisma.providerApplication.update({ where: { id: applicationId }, data: {
      status: "pending", version: { increment: 1 }, originLatitude: 39.98, originLongitude: 116.31,
      serviceRadiusM: 5000, tierPricing: [{ maxDistanceM: 5000, priceCents: 6000 }],
      healthReportMediaId: documentId, healthReportIssuedAt: document.issuedAt, healthReportExpiresAt: document.expiresAt,
    } });
    const approved = await decideReviewApplication({ applicationId, adminId, action: "APPROVE", version: 2, checklist: blank, idempotencyKey: randomUUID() });
    expect(approved.application.missingRequirements).toEqual([]);
    expect(approved.application.isListed).toBe(true);
    // 资料齐全、清单未核时也属于强制通过 → 同样设为全能
    expect((await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } })).species).toEqual(["全部"]);
  });

  it("工单可直接模拟处理，但不伪造任务核验", async () => {
    const key = randomUUID();
    const resolved = await decideAdminIssue({ issueId, adminId, decision: "RESOLVED", reason: "", idempotencyKey: key });
    expect(resolved.status).toBe("RESOLVED");
    expect((await decideAdminIssue({ issueId, adminId, decision: "RESOLVED", reason: "", idempotencyKey: key })).id).toBe(issueId);
    expect(await prisma.verificationV13.count({ where: { taskId, fulfillmentState: "HUMAN_CONFIRMED" } })).toBe(0);
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).not.toBe("HUMAN_CONFIRMED");
  });

  it("投诉可直接给结论，订单演示状态持久化但不改变真实状态", async () => {
    const complaint = await createComplaint({ id: ownerId }, { orderId, category: "COMMUNICATION", description: "路演投诉", mediaIds: [], requestedResolution: "请说明", idempotencyKey: randomUUID() });
    complaintId = complaint.id;
    const answer = await resolveComplaint(complaintId, { id: adminId }, { verdict: "PARTLY_UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "路演处理说明", idempotencyKey: randomUUID() });
    expect(answer.status).toBe("ANSWERED");
    const key = randomUUID();
    expect((await setDemoOrderStatus({ orderId, adminId, status: "COMPLETED", idempotencyKey: key })).replayed).toBe(false);
    expect((await setDemoOrderStatus({ orderId, adminId, status: "COMPLETED", idempotencyKey: key })).replayed).toBe(true);
    await expect(setDemoOrderStatus({ orderId, adminId, status: "CANCELLED", idempotencyKey: key })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await readDemoOrderStatus(orderId, adminId)).status).toBe("COMPLETED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("IN_PROGRESS");
  });

  it("关闭演示模式后仍执行原有审核与工单校验", async () => {
    process.env.DEMO_MODE = "false";
    try {
      await expect(decideReviewApplication({ applicationId, adminId, action: "APPROVE", version: 1, checklist: blank, idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(decideAdminIssue({ issueId, adminId, decision: "RESOLVED", reason: "", idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(setDemoOrderStatus({ orderId, adminId, status: "COMPLETED", idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally { process.env.DEMO_MODE = "true"; }
  });
});
