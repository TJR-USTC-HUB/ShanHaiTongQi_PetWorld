import { randomBytes } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { readProviderReport, saveProviderReport } from "@/server/admin/report-storage";
import { createProviderApplication } from "@/server/providers";

const suffix = randomBytes(8).toString("hex");
let userId = "", documentId = "", applicationId = "", profileId = "", storageKey = "";

afterAll(async () => {
  if (applicationId) await prisma.providerApplication.deleteMany({ where: { id: applicationId } });
  if (documentId) await prisma.providerDocument.deleteMany({ where: { id: documentId } });
  if (profileId) await prisma.providerProfile.deleteMany({ where: { id: profileId } });
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  if (storageKey) await unlink(path.join(path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads"), storageKey)).catch(() => undefined);
});

describe("private provider report", () => {
  it("stores a report privately, deduplicates a retry, and reads it only by a linked application", async () => {
    const user = await prisma.user.create({ data: { displayName: "报告申请人", phone: `report-${suffix}` } });
    userId = user.id;
    const file = new File([`%PDF-1.7\nprivate-test-${suffix}\n%%EOF`], "health.pdf", { type: "application/pdf" });
    const first = await saveProviderReport({ applicantId: userId, file });
    const second = await saveProviderReport({ applicantId: userId, file });
    expect(second.documentId).toBe(first.documentId);
    documentId = first.documentId;
    storageKey = (await prisma.providerDocument.findUniqueOrThrow({ where: { id: documentId } })).storageKey;
    const application = await createProviderApplication({
      applicantId: userId, serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"],
      priceText: "30 元", bio: "照护经验", linkedPublicPetIds: [],
      healthReportMediaId: documentId,
      healthReportIssuedAt: "2026-11-01T00:00:00.000Z",
      healthReportExpiresAt: "2027-11-01T00:00:00.000Z",
    });
    applicationId = application.id;
    profileId = application.profileId!;
    const result = await readProviderReport(applicationId);
    expect(result.document.id).toBe(documentId);
    expect(result.document.mimeType).toBe("application/pdf");
    expect(result.file.toString()).toContain("private-test-");
    expect(storageKey).toMatch(/^provider-documents\//);
  });

  it("rejects bytes with a misleading image filename", async () => {
    const file = new File(["not an image"], "fake.png", { type: "image/png" });
    await expect(saveProviderReport({ applicantId: userId, file })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});
