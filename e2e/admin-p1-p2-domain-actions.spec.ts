import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");

async function pngBytes(background: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 32, height: 32, channels: 3, background } }).png().toBuffer();
}

test("P1/P2 真实后台页面：任务重验、补交材料、撤回错图、报告新版本更正、资格材料维护及双端一致", async ({ page, context }) => {
  const db = new PrismaClient();
  const suffix = `e2e-p12-${randomUUID().slice(0, 8)}`;
  const owner = await db.user.findUniqueOrThrow({ where: { demoKey: "A" } });
  const sitter = await db.user.findUniqueOrThrow({ where: { demoKey: "B" } });
  const pet = await db.pet.findUniqueOrThrow({ where: { slug: "naitang-demo" } });
  const provider = await db.providerProfile.findFirstOrThrow({ where: { userId: sitter.id } });

  const order = await db.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId: owner.id,
      petId: pet.id,
      providerId: provider.id,
      sitterId: sitter.id,
      status: "IN_PROGRESS",
      serviceType: "PET_HOME_VISIT",
      district: "海淀区",
      priceCents: 6_800,
      ownerConfirmedAt: new Date(Date.now() - 30 * 60_000),
      providerConfirmedAt: new Date(Date.now() - 25 * 60_000),
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    },
  });
  const visit = await db.visitV13.create({
    data: {
      orderId: order.id,
      sitterId: sitter.id,
      checkinState: "LOCATION_PLAUSIBLE",
      checkinAt: new Date(Date.now() - 10 * 60_000),
    },
  });
  const task = await db.taskV13.create({
    data: {
      orderId: order.id,
      visitId: visit.id,
      contractVersion: 1,
      code: "FEED",
      title: "按约定喂食",
      instruction: "喂食 40g",
      requiredEvidence: ["SINGLE"],
      verificationQuestions: [],
    },
  });
  await db.careContractV13.create({
    data: {
      orderId: order.id,
      version: 1,
      content: { tasks: [{ code: "FEED", title: "按约定喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] }] },
      requiredEvidence: ["SINGLE"],
      verificationQuestions: [],
      contractHash: `${suffix}-hash`,
      approvalStatus: "ACTIVE",
      approvedByOwnerAt: new Date(Date.now() - 30 * 60_000),
      acceptedByProviderAt: new Date(Date.now() - 25 * 60_000),
    },
  });

  const application = await db.providerApplication.create({
    data: {
      applicantId: sitter.id,
      profileId: provider.id,
      serviceTypes: ["PET_HOME_VISIT"],
      species: ["猫"],
      districts: ["海淀区"],
      priceText: "50元/次",
      bio: `${suffix} 资格维护测试`,
      status: "pending",
      version: 1,
    },
  });
  const initialDoc = await db.providerDocument.create({
    data: {
      applicantId: sitter.id,
      providerId: provider.id,
      applicationId: application.id,
      type: "HEALTH_REPORT",
      storageKey: `provider-docs/${suffix}-placeholder.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 64,
      sha256: `${suffix}-doc-sha`,
      originalName: "health-check.pdf",
      status: "SUBMITTED",
    },
  });
  await db.providerApplication.update({ where: { id: application.id }, data: { healthReportMediaId: initialDoc.id } });

  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const createdFiles: string[] = [];
  try {
    // 1. Admin login at desktop 1440px
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin/login");
    await page.getByLabel("用户名").fill(process.env.ADMIN_BOOTSTRAP_USERNAME!);
    await page.getByLabel("密码").fill(process.env.ADMIN_BOOTSTRAP_PASSWORD!);
    await page.getByRole("button", { name: "登录后台" }).click();
    await expect(page.getByRole("link", { name: "订单管理" })).toBeVisible({ timeout: 15_000 });

    // 2. Open order workspace -> P1 Admin Task Reverify (real UI click, missing photo -> INSUFFICIENT)
    await page.goto(`/admin/orders/${order.id}`);
    await expect(page.getByRole("heading", { name: "订单详情" })).toBeVisible();
    const reverifyPanel = page.locator(`[data-admin-task-reverify="${task.id}"]`);
    await reverifyPanel.locator("summary").click();
    await expect(reverifyPanel.getByLabel("重验原因")).toBeVisible();
    await reverifyPanel.getByLabel("重验原因").fill("人工核查当前缺图状态并触发规则重验");
    await reverifyPanel.getByRole("button", { name: "发起重新核验" }).click();
    await expect(reverifyPanel).toContainText("已生成第 1 版核验");
    await expect(reverifyPanel).toContainText("核验已完成");
    await expect(reverifyPanel.getByRole("link", { name: "查看该版核验" })).toBeVisible();

    expect(await db.verificationV13.count({ where: { taskId: task.id } })).toBe(1);
    expect(await db.adminActionLog.count({ where: { action: "TASK_REVERIFY_COMPLETED", targetId: task.id } })).toBe(1);
    const adminVerifyEvent = await db.orderEventV13.findFirst({ where: { orderId: order.id, eventType: "TASK_VERIFIED" } });
    expect(JSON.stringify(adminVerifyEvent?.payload)).toContain('"actorType":"ADMIN"');

    // 3. P2 Admin Supplement Evidence (real file upload via FormData)
    const supplementPanel = page.locator(`[data-admin-task-supplement="${task.id}"]`);
    await supplementPanel.locator("summary").click();
    const firstPhoto = await pngBytes({ r: 230, g: 190, b: 170 });
    await supplementPanel.locator('input[type="file"]').setInputFiles({
      name: "wrong-shot.png",
      mimeType: "image/png",
      buffer: firstPhoto,
    });
    await supplementPanel.getByLabel("补交原因").fill("客服临时上传待核对现场图");
    await supplementPanel.getByRole("button", { name: "上传补交材料" }).click();
    await expect(supplementPanel).toContainText("已补交材料");

    const ev1 = await db.evidenceV13.findFirstOrThrow({ where: { taskId: task.id, withdrawnAt: null } });
    createdFiles.push(ev1.originalObjectKey, ev1.previewObjectKey);
    expect(ev1.sourceState).toBe("SUPPLEMENTAL_UPLOAD");
    expect(existsSync(path.join(root, ev1.originalObjectKey))).toBe(true);

    // 4. P2 Admin Withdraw Wrong Evidence (preserves original bytes)
    const withdrawPanel = page.locator(`[data-admin-evidence-withdraw="${ev1.id}"]`);
    await expect(withdrawPanel).toBeVisible();
    await withdrawPanel.locator("summary").click();
    await withdrawPanel.getByLabel("撤回原因").fill("错传含隐私区域图片，需移出核验");
    await withdrawPanel.getByRole("button", { name: "确认撤回材料" }).click();
    await expect(page.locator(".admin-evidence-card").first()).toContainText("已撤回");
    expect(existsSync(path.join(root, ev1.originalObjectKey))).toBe(true);
    expect(await db.adminActionLog.count({ where: { action: "ADMIN_EVIDENCE_WITHDRAWN", targetId: ev1.id } })).toBe(1);

    // 5. Re-upload clean photo & trigger second P1 Admin Reverify -> EVIDENCE_SUPPORTED
    const secondPhoto = await pngBytes({ r: 165, g: 225, b: 190 });
    await supplementPanel.locator('input[type="file"]').setInputFiles({
      name: "clean-bowl.png",
      mimeType: "image/png",
      buffer: secondPhoto,
    });
    await supplementPanel.getByLabel("补交原因").fill("补交清晰合格喂食照片");
    await supplementPanel.getByRole("button", { name: "上传补交材料" }).click();
    await expect(supplementPanel).toContainText("已补交材料");
    const ev2 = await db.evidenceV13.findFirstOrThrow({ where: { taskId: task.id, withdrawnAt: null } });
    createdFiles.push(ev2.originalObjectKey, ev2.previewObjectKey);

    await reverifyPanel.getByLabel("重验原因").fill("补交清晰照片后执行第二次后台重验");
    await reverifyPanel.getByRole("button", { name: "发起重新核验" }).click();
    await expect(reverifyPanel).toContainText("证据支持本项记录");

    // 6. P2 Admin Report New-Version Correction (SUBMITTED with v1 -> creates v2 preserving v1)
    await db.order.update({ where: { id: order.id }, data: { status: "SUBMITTED" } });
    await db.reportV13.create({
      data: {
        orderId: order.id,
        contractVersion: 1,
        version: 1,
        status: "DRAFT",
        snapshot: {
          orderId: order.id,
          contractVersion: 1,
          items: [{ taskId: task.id, evidenceIds: [ev2.id], verificationIds: [], issueIds: [], fulfillmentState: "EVIDENCE_SUPPORTED" }],
          state: "DRAFT",
          generatedAt: new Date().toISOString(),
          summary: "初始自动报告摘要",
          generationMode: "rule",
        },
      },
    });
    await page.reload();
    const reportPanel = page.locator(`[data-admin-report-correct="${order.id}"]`);
    await reportPanel.locator("summary").click();
    await reportPanel.getByLabel(/更正后的报告摘要/).fill("客服已核对补交喂食照片与时间线，服务完整待主人验收。");
    await reportPanel.getByLabel(/更正原因/).fill("补充说明撤回错图后的补正结果");
    await reportPanel.getByRole("button", { name: "生成第 2 版" }).click();
    await expect(page.getByText(/报告第 2 版/)).toBeVisible();
    await expect(page.getByText(/报告第 1 版/)).toBeVisible();
    expect(await db.reportV13.count({ where: { orderId: order.id } })).toBe(2);
    expect(await db.adminActionLog.count({ where: { action: "ADMIN_REPORT_VERSION_CORRECTED" } })).toBeGreaterThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // 7. P2 Provider Qualification Document Maintenance & Supplement on /admin/reviews/[id]
    await page.goto(`/admin/reviews/${application.id}`);
    await expect(page.getByRole("heading", { name: "宠托师审核详情" })).toBeVisible();
    const docMaintain = page.locator(`[data-admin-doc-maintain="${initialDoc.id}"]`);
    await docMaintain.locator("summary").click();
    await docMaintain.getByLabel("材料状态").selectOption("ACCEPTED");
    await docMaintain.getByLabel("出具日期").fill("2026-11-01");
    await docMaintain.getByLabel("到期日期").fill("2027-11-01");
    await docMaintain.getByLabel("维护原因").fill("审核员已核验体检原件并确认有效");
    await docMaintain.getByRole("button", { name: "保存材料维护" }).click();
    await expect(page.getByText(/体检报告 · 已接受/)).toBeVisible();

    const docSupp = page.locator(`[data-admin-doc-supplement="${application.id}"]`);
    await docSupp.locator("summary").click();
    await docSupp.getByLabel("材料类型").selectOption("EXPERIENCE_PROOF");
    await docSupp.locator('input[type="file"]').setInputFiles({
      name: "experience-cert.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(`%PDF-1.4\n% ${suffix}\n%%EOF\n`, "utf8"),
    });
    await docSupp.getByLabel("补充说明").fill("后台补录线下核验过的照护经验证明");
    await docSupp.getByRole("button", { name: "上传资格材料" }).click();
    await expect(page.getByText(/经验材料 · 已提交/)).toBeVisible();
    const addedDoc = await db.providerDocument.findFirstOrThrow({ where: { applicationId: application.id, type: "EXPERIENCE_PROOF" } });
    createdFiles.push(addedDoc.storageKey);
    expect(await db.adminActionLog.count({ where: { action: "PROVIDER_DOCUMENT_MAINTAINED", targetId: initialDoc.id } })).toBe(1);
    expect(await db.adminActionLog.count({ where: { action: "PROVIDER_DOCUMENT_SUPPLEMENTED", targetId: addedDoc.id } })).toBe(1);

    // 8. Owner mobile view parity at 390px and 367px (same order facts, zero overflow, zero errors)
    const ownerPage = await context.newPage();
    const ownerErrors: string[] = [];
    ownerPage.on("pageerror", (err) => ownerErrors.push(err.message));
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await loginDemoViaForm(ownerPage, "A");
    await ownerPage.goto(`/mobile/service?orderId=${encodeURIComponent(order.id)}`);
    await expect(ownerPage.locator("body")).toContainText("按约定喂食", { timeout: 15_000 });
    expect(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await ownerPage.setViewportSize({ width: 367, height: 724 });
    await ownerPage.waitForTimeout(200);
    expect(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await ownerPage.close();

    expect(pageErrors).toEqual([]);
    expect(ownerErrors).toEqual([]);
  } finally {
    for (const rel of createdFiles) await unlink(path.join(root, rel)).catch(() => undefined);
    await db.providerDocument.deleteMany({ where: { applicationId: application.id } }).catch(() => undefined);
    await db.providerApplication.delete({ where: { id: application.id } }).catch(() => undefined);
    await db.order.delete({ where: { id: order.id } }).catch(() => undefined);
    await db.dataMaintenanceJob.deleteMany({ where: { input: { path: ["orderId"], equals: order.id } } }).catch(() => undefined);
    await db.dataMaintenanceJob.deleteMany({ where: { input: { path: ["applicationId"], equals: application.id } } }).catch(() => undefined);
    await db.adminActionLog.deleteMany({ where: { targetId: { in: [task.id, order.id, application.id, initialDoc.id] } } }).catch(() => undefined);
    await db.$disconnect();
  }
});
