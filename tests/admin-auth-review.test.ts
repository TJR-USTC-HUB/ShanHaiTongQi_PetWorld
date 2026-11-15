import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { authenticateAdmin, hashAdminPassword } from "@/server/admin/auth";
import { decideReviewApplication, getReviewApplication } from "@/server/admin/reviews";
import { createProviderApplication } from "@/server/providers";

const suffix = randomBytes(6).toString("hex");
const password = randomBytes(24).toString("base64url");
const username = `admin-review-${suffix}`;
let adminId = "";
let applicantId = "";
let profileId = "";
let applicationId = "";
let documentId = "";

afterAll(async () => {
  if (applicationId) await prisma.providerApplication.deleteMany({ where: { id: applicationId } });
  if (documentId) await prisma.providerDocument.deleteMany({ where: { id: documentId } });
  if (profileId) await prisma.providerProfile.deleteMany({ where: { id: profileId } });
  if (applicantId) await prisma.user.deleteMany({ where: { id: applicantId } });
  if (adminId) {
    await prisma.adminActionLog.deleteMany({ where: { adminId } });
    await prisma.adminAccount.deleteMany({ where: { id: adminId } });
  }
});

describe("independent administrator login and provider review", () => {
  it("locks after five incorrect passwords and records login/logout context without the password", async () => {
    const admin = await prisma.adminAccount.create({
      data: { username, passwordHash: hashAdminPassword(password), displayName: "审核员", role: "REVIEWER" },
    });
    adminId = admin.id;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await expect(authenticateAdmin({ username, password: "wrong-password" })).rejects.toMatchObject({
        code: attempt === 5 ? "LOCKED" : "INVALID_CREDENTIALS",
      });
    }
    const locked = await prisma.adminAccount.findUniqueOrThrow({ where: { id: adminId } });
    expect(locked.failedAttempts).toBe(5);
    expect(locked.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    await expect(authenticateAdmin({ username, password })).rejects.toMatchObject({ code: "LOCKED" });
    await prisma.adminAccount.update({ where: { id: adminId }, data: { lockedUntil: null, failedAttempts: 0 } });
    const result = await authenticateAdmin({ username, password });
    expect(result.admin).toMatchObject({ id: adminId, role: "REVIEWER" });
    expect(result.admin).not.toHaveProperty("passwordHash");
    const logs = await prisma.adminActionLog.findMany({ where: { adminId } });
    expect(logs.filter((log) => log.action === "ADMIN_LOGIN_FAILED")).toHaveLength(5);
    expect(logs.some((log) => log.action === "ADMIN_LOGIN")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(password);
  });

  it("requires a full checklist, preserves resubmission version, and performs one audited decision per key", async () => {
    const applicant = await prisma.user.create({ data: { displayName: "待审核宠托师", phone: `admin-review-${suffix}` } });
    applicantId = applicant.id;
    const document = await prisma.providerDocument.create({ data: {
      applicantId, type: "HEALTH_REPORT", storageKey: `provider-documents/test/${suffix}.pdf`,
      mimeType: "application/pdf", sizeBytes: 5, sha256: randomBytes(32).toString("hex"), originalName: "report.pdf",
    } });
    documentId = document.id;
    const proposal = {
      applicantId, serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"],
      priceText: "30 元起", bio: "上门照护经验三年", linkedPublicPetIds: [],
      originLatitude: 39.98, originLongitude: 116.31, serviceRadiusM: 5000,
      tierPricing: [{ maxDistanceM: 3000, priceCents: 3000 }, { maxDistanceM: 5000, priceCents: 3500 }],
      healthReportMediaId: documentId,
      healthReportIssuedAt: "2026-11-01T00:00:00.000Z",
      healthReportExpiresAt: "2027-11-01T00:00:00.000Z",
    };
    const application = await createProviderApplication(proposal);
    applicationId = application.id;
    profileId = application.profileId!;
    const checklist = { profile: true, location: true, pricing: true, health: true, experience: true, history: true };
    expect((await getReviewApplication(applicationId)).application.missingRequirements).toEqual([]);
    await expect(decideReviewApplication({
      applicationId, adminId, action: "APPROVE", version: 1,
      checklist: { ...checklist, health: false }, idempotencyKey: `${suffix}-bad`,
    })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(decideReviewApplication({
      applicationId, adminId, action: "REQUEST_MORE", version: 1,
      checklist, idempotencyKey: `${suffix}-no-reason`,
    })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const returned = await decideReviewApplication({
      applicationId, adminId, action: "REQUEST_MORE", version: 1,
      checklist, reason: "请补充服务范围说明", idempotencyKey: `${suffix}-return`,
    });
    expect(returned.application.status).toBe("NEEDS_MORE_INFO");
    expect((await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } })).isListed).toBe(false);
    expect((await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } })).tierPricing).toBeNull();
    const resubmitted = await createProviderApplication({ ...proposal, bio: "补充后的上门照护说明" });
    expect(resubmitted.id).toBe(applicationId);
    expect(resubmitted.version).toBe(2);
    expect(resubmitted.status).toBe("pending");
    const retry = await createProviderApplication({ ...proposal, bio: "补充后的上门照护说明" });
    expect(retry.id).toBe(applicationId);
    expect(retry.version).toBe(2);
    const approved = await decideReviewApplication({
      applicationId, adminId, action: "APPROVE", version: 2,
      checklist, idempotencyKey: `${suffix}-approve`,
    });
    expect(approved.application.status).toBe("APPROVED");
    const approvedProfile = await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect(approvedProfile.isListed).toBe(true);
    expect(approvedProfile.tierPricing).toEqual(proposal.tierPricing);
    const replay = await decideReviewApplication({
      applicationId, adminId, action: "APPROVE", version: 2,
      checklist, idempotencyKey: `${suffix}-approve`,
    });
    expect(replay.replayed).toBe(true);
    const logs = await prisma.providerReviewLog.findMany({ where: { applicationId }, orderBy: { createdAt: "asc" } });
    expect(logs).toHaveLength(2);
    expect(logs.map((log) => log.applicationVersion)).toEqual([1, 2]);
    expect((logs[0].checklist as Record<string, unknown>).applicationSnapshot).toBeTruthy();
    expect(await prisma.notificationV13.count({ where: { userId: applicantId, type: "PROVIDER_REVIEW" } })).toBe(2);
    expect(await prisma.adminActionLog.count({ where: { adminId, targetId: applicationId } })).toBe(2);
    const revisedPricing = [{ maxDistanceM: 3000, priceCents: 3200 }, { maxDistanceM: 5000, priceCents: 3700 }];
    const changed = await createProviderApplication({ ...proposal, tierPricing: revisedPricing, serviceRadiusM: 6000, bio: "补充后的上门照护说明" });
    expect(changed.version).toBe(3);
    expect(changed.status).toBe("pending");
    const pendingProfile = await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect(pendingProfile.isListed).toBe(false);
    expect(pendingProfile.tierPricing).toEqual(proposal.tierPricing);
    await decideReviewApplication({ applicationId, adminId, action: "APPROVE", version: 3,
      checklist, idempotencyKey: `${suffix}-reapprove` });
    const reapprovedProfile = await prisma.providerProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect(reapprovedProfile.isListed).toBe(true);
    expect(reapprovedProfile.tierPricing).toEqual(revisedPricing);
  });
});
