import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";
import sharp from "sharp";
import { prisma } from "../src/server/db";

test("上传的宠物照片、现场证据、投诉附图和申请文档可在后台按权限查看", async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await browser.newContext();
  const sitter = await browser.newContext();
  const admin = await browser.newContext();
  const storedKeys: string[] = [];
  let orderId = "", petId = "", mediaId = "", evidenceId = "", complaintId = "", applicationId = "", documentId = "", imageDocumentId = "";
  try {
    const ownerLogin = await owner.request.post("http://127.0.0.1:3100/api/auth/demo", { data: { demoKey: "A" } });
    const sitterLogin = await sitter.request.post("http://127.0.0.1:3100/api/auth/demo", { data: { demoKey: "C" } });
    expect(ownerLogin.ok()).toBe(true);
    expect(sitterLogin.ok()).toBe(true);
    const ownerId = (await ownerLogin.json()).data.user.id as string;
    const sitterId = (await sitterLogin.json()).data.user.id as string;
    const profile = await prisma.providerProfile.findFirstOrThrow({ where: { userId: sitterId, status: "approved", isListed: true } });
    const adminLogin = await admin.request.post("http://127.0.0.1:3100/api/admin/auth/login", {
      data: { username: process.env.ADMIN_BOOTSTRAP_USERNAME, password: process.env.ADMIN_BOOTSTRAP_PASSWORD },
    });
    expect(adminLogin.ok()).toBe(true);

    const petResponse = await owner.request.post("http://127.0.0.1:3100/api/pets", {
      data: { name: `预览测试猫${randomUUID().slice(0, 6)}`, species: "猫" },
    });
    expect(petResponse.status()).toBe(201);
    petId = (await petResponse.json()).data.pet.id as string;
    const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#e97859" } }).png().toBuffer();
    const mediaResponse = await owner.request.post("http://127.0.0.1:3100/api/media", {
      multipart: { file: { name: "pet.png", mimeType: "image/png", buffer: png }, petId },
    });
    expect(mediaResponse.status()).toBe(201);
    mediaId = (await mediaResponse.json()).data.media.id as string;
    storedKeys.push((await prisma.media.findUniqueOrThrow({ where: { id: mediaId } })).storageKey);
    expect((await owner.request.patch(`http://127.0.0.1:3100/api/pets/${petId}/avatar`, { data: { mediaId } })).ok()).toBe(true);

    const order = await prisma.order.create({ data: {
      source: "PLATFORM_MATCHED", ownerId, petId, sitterId, providerId: profile.id,
      status: "IN_PROGRESS", district: "海淀区",
    } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId, checkinState: "LOCATION_PLAUSIBLE", checkinAt: new Date() } });
    const task = await prisma.taskV13.create({ data: {
      orderId, visitId: visit.id, contractVersion: 1, code: "OBSERVE", title: "观察宠物状态",
      instruction: "如实记录", requiredEvidence: ["SINGLE"], verificationQuestions: [],
    } });
    const tokenResponse = await sitter.request.post(`http://127.0.0.1:3100/api/tasks/${task.id}/capture-token`);
    expect(tokenResponse.ok()).toBe(true);
    const captureToken = (await tokenResponse.json()).data.token as string;
    const evidenceResponse = await sitter.request.post(`http://127.0.0.1:3100/api/tasks/${task.id}/evidences`, {
      multipart: { file: { name: "scene.png", mimeType: "image/png", buffer: png }, evidenceRole: "SINGLE", captureToken, idempotencyKey: randomUUID() },
    });
    expect(evidenceResponse.ok(), await evidenceResponse.text()).toBe(true);
    const evidence = await prisma.evidenceV13.findFirstOrThrow({ where: { taskId: task.id } });
    evidenceId = evidence.id;
    storedKeys.push(evidence.originalObjectKey, evidence.previewObjectKey);

    const complaintResponse = await owner.request.post("http://127.0.0.1:3100/api/complaints", { data: {
      orderId, category: "OTHER", description: "请核对上传图片", mediaIds: [mediaId],
      requestedResolution: "人工查看", idempotencyKey: randomUUID(),
    } });
    expect(complaintResponse.status(), await complaintResponse.text()).toBe(201);
    complaintId = (await complaintResponse.json()).data.complaint.id as string;

    const pdfPage = await sitter.newPage();
    await pdfPage.setContent(`<h1>测试资料 ${randomUUID()}</h1>`);
    const pdf = await pdfPage.pdf({ format: "A4" });
    await pdfPage.close();
    const documentResponse = await sitter.request.post("http://127.0.0.1:3100/api/provider-applications/report", {
      multipart: { file: { name: "health.pdf", mimeType: "application/pdf", buffer: pdf } },
    });
    expect(documentResponse.status(), await documentResponse.text()).toBe(201);
    documentId = (await documentResponse.json()).data.documentId as string;
    storedKeys.push((await prisma.providerDocument.findUniqueOrThrow({ where: { id: documentId } })).storageKey);
    applicationId = (await prisma.providerApplication.create({ data: {
      applicantId: sitterId, profileId: profile.id, serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"],
      districts: ["海淀区"], priceText: "待确认", bio: "测试申请",
      healthReportMediaId: documentId,
    } })).id;
    const imageDocumentResponse = await sitter.request.post("http://127.0.0.1:3100/api/provider-applications/report", {
      multipart: { file: { name: "report.png", mimeType: "image/png", buffer: png } },
    });
    expect(imageDocumentResponse.status(), await imageDocumentResponse.text()).toBe(201);
    imageDocumentId = (await imageDocumentResponse.json()).data.documentId as string;
    storedKeys.push((await prisma.providerDocument.findUniqueOrThrow({ where: { id: imageDocumentId } })).storageKey);
    await prisma.providerDocument.update({ where: { id: imageDocumentId }, data: { applicationId } });

    const base = "http://127.0.0.1:3100/api/admin";
    const avatarUrl = `${base}/orders/${orderId}/pet-avatar`;
    const evidenceUrl = `${base}/orders/${orderId}/evidences/${evidenceId}/preview`;
    const complaintUrl = `${base}/complaints/${complaintId}/media/${mediaId}`;
    const documentUrl = `${base}/reviews/${applicationId}/documents/${documentId}`;
    const imageDocumentUrl = `${base}/reviews/${applicationId}/documents/${imageDocumentId}`;
    for (const url of [avatarUrl, evidenceUrl, complaintUrl]) {
      expect((await owner.request.get(url)).status()).toBe(401);
      const response = await admin.request.get(url);
      expect(response.status(), url).toBe(200);
      expect(response.headers()["cache-control"]).toContain("no-store");
      expect((await sharp(await response.body()).metadata()).format).toBe("webp");
    }
    const pdfResponse = await admin.request.get(documentUrl);
    expect(pdfResponse.status()).toBe(200);
    expect(pdfResponse.headers()["content-type"]).toContain("application/pdf");
    expect(pdfResponse.headers()["content-disposition"]).toContain("inline");
    expect((await pdfResponse.body()).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await owner.request.get(documentUrl)).status()).toBe(401);
    expect((await owner.request.get(imageDocumentUrl)).status()).toBe(401);
    const imageDocumentResponseFromAdmin = await admin.request.get(imageDocumentUrl);
    expect(imageDocumentResponseFromAdmin.status()).toBe(200);
    expect(imageDocumentResponseFromAdmin.headers()["content-type"]).toContain("image/webp");
    expect((await sharp(await imageDocumentResponseFromAdmin.body()).metadata()).format).toBe("webp");
    expect((await admin.request.get(`${base}/orders/wrong/evidences/${evidenceId}/preview`)).status()).toBe(404);
    expect((await admin.request.get(`${base}/reviews/wrong/documents/${documentId}`)).status()).toBe(404);

    const page = await admin.newPage();
    await page.goto(`http://127.0.0.1:3100/admin/orders/${orderId}`);
    const preview = page.getByAltText("现场照片的水印预览");
    await expect(preview).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.goto(`http://127.0.0.1:3100/admin/complaints/${complaintId}`);
    const complaintImage = page.getByAltText("投诉附图第 1 张图片");
    await expect(complaintImage).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => complaintImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.goto(`http://127.0.0.1:3100/admin/reviews/${applicationId}`);
    const pdfLink = page.getByRole("link", { name: /查看资料文档/ });
    await expect(pdfLink).toBeVisible({ timeout: 20_000 });
    await expect(pdfLink).toHaveAttribute("href", documentUrl.replace("http://127.0.0.1:3100", ""));
    if (process.env.PETWORLD_PDF_HEADED === "true") {
      // 无界面 Chromium 会中止 PDF 导航；用本机 Chrome 单独核对内联查看。
      const headedBrowser = await chromium.launch({ channel: "chrome", headless: false });
      try {
        const headedContext = await headedBrowser.newContext();
        await headedContext.addCookies(await admin.cookies());
        const headedPage = await headedContext.newPage();
        await headedPage.goto(`http://127.0.0.1:3100/admin/reviews/${applicationId}`);
        const [popup] = await Promise.all([headedPage.waitForEvent("popup"), headedPage.getByRole("link", { name: /查看资料文档/ }).click()]);
        await expect(popup).toHaveURL(documentUrl, { timeout: 10_000 });
        await popup.close();
        await headedContext.close();
      } finally { await headedBrowser.close(); }
    }
    const reportImage = page.getByAltText("report.png");
    await expect(reportImage).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => reportImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    expect(await prisma.adminActionLog.count({ where: { action: "ORDER_EVIDENCE_VIEW", targetId: evidenceId } })).toBeGreaterThan(0);
    expect(await prisma.adminActionLog.count({ where: { action: "VIEW_PROVIDER_DOCUMENT", targetId: documentId } })).toBeGreaterThan(0);
    expect(await prisma.adminActionLog.count({ where: { action: "VIEW_PROVIDER_DOCUMENT", targetId: imageDocumentId } })).toBeGreaterThan(0);
  } finally {
    if (orderId) await prisma.order.deleteMany({ where: { id: orderId } });
    if (applicationId) await prisma.providerApplication.deleteMany({ where: { id: applicationId } });
    if (documentId || imageDocumentId) await prisma.providerDocument.deleteMany({ where: { id: { in: [documentId, imageDocumentId].filter(Boolean) } } });
    if (mediaId) await prisma.media.deleteMany({ where: { id: mediaId } });
    if (petId) await prisma.pet.deleteMany({ where: { id: petId } });
    const auditedIds = [mediaId, evidenceId, documentId, imageDocumentId].filter(Boolean);
    if (auditedIds.length) await prisma.adminActionLog.deleteMany({ where: { targetId: { in: auditedIds } } });
    const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
    for (const key of storedKeys) await unlink(path.join(root, key)).catch(() => undefined);
    await Promise.all([owner.close(), sitter.close(), admin.close()]);
  }
});
