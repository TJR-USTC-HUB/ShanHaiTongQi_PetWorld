import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

async function loginAdmin(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/login");
  await page.getByLabel("用户名").fill(process.env.ADMIN_BOOTSTRAP_USERNAME!);
  await page.getByLabel("密码").fill(process.env.ADMIN_BOOTSTRAP_PASSWORD!);
  await page.getByRole("button", { name: "登录后台" }).click();
  await expect(page.getByRole("link", { name: "订单管理" })).toBeVisible({ timeout: 15_000 });
}

test("A11 接单前取消、A12 履约中申请取消并保留已执行记录、A13/A14 完成后售后模拟部分返还与结案", async ({ browser }) => {
  test.setTimeout(180_000);
  const db = new PrismaClient();
  const suffix = `a111213-${randomUUID().slice(0, 8)}`;
  const owner = await db.user.findUniqueOrThrow({ where: { demoKey: "A" } });
  const sitter = await db.user.findUniqueOrThrow({ where: { demoKey: "B" } });
  const pet = await db.pet.findUniqueOrThrow({ where: { slug: "naitang-demo" } });
  const provider = await db.providerProfile.findFirstOrThrow({ where: { userId: sitter.id } });

  // Order A11: PROVIDER_PENDING (before sitter accepts)
  const orderA11 = await db.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId: owner.id,
      petId: pet.id,
      providerId: provider.id,
      sitterId: sitter.id,
      status: "PROVIDER_PENDING",
      serviceType: "PET_HOME_VISIT",
      district: "海淀区",
      priceCents: 6_000,
      ownerConfirmedAt: new Date(Date.now() - 20 * 60_000),
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    },
  });

  // Order A12: IN_PROGRESS with executed check-in & submitted feeding task
  const orderA12 = await db.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId: owner.id,
      petId: pet.id,
      providerId: provider.id,
      sitterId: sitter.id,
      status: "IN_PROGRESS",
      serviceType: "PET_HOME_VISIT",
      district: "海淀区",
      priceCents: 7_500,
      ownerConfirmedAt: new Date(Date.now() - 40 * 60_000),
      providerConfirmedAt: new Date(Date.now() - 35 * 60_000),
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    },
  });
  const visitA12 = await db.visitV13.create({
    data: {
      orderId: orderA12.id,
      sitterId: sitter.id,
      checkinState: "LOCATION_PLAUSIBLE",
      checkinAt: new Date(Date.now() - 15 * 60_000),
    },
  });
  const taskA12 = await db.taskV13.create({
    data: {
      orderId: orderA12.id,
      visitId: visitA12.id,
      contractVersion: 1,
      code: "FEED",
      title: "按约定喂食",
      instruction: "喂食 40g",
      requiredEvidence: [],
      verificationQuestions: [],
      status: "SUBMITTED",
      fulfillmentState: "EVIDENCE_SUPPORTED",
      submittedAt: new Date(Date.now() - 10 * 60_000),
      submission: { amountG: 40, observation: "已完成添粮" },
    },
  });

  // Order A13: COMPLETED + simulated paid via real wallet API below
  const orderA13 = await db.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId: owner.id,
      petId: pet.id,
      providerId: provider.id,
      sitterId: sitter.id,
      status: "COMPLETED",
      serviceType: "PET_HOME_VISIT",
      district: "海淀区",
      priceCents: 8_000,
      ownerConfirmedAt: new Date(Date.now() - 120 * 60_000),
      providerConfirmedAt: new Date(Date.now() - 110 * 60_000),
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    },
  });
  const visitA13 = await db.visitV13.create({
    data: {
      orderId: orderA13.id,
      sitterId: sitter.id,
      checkinState: "LOCATION_PLAUSIBLE",
      checkoutState: "LOCATION_PLAUSIBLE",
      checkinAt: new Date(Date.now() - 90 * 60_000),
      checkoutAt: new Date(Date.now() - 60 * 60_000),
    },
  });
  const taskA13 = await db.taskV13.create({
    data: {
      orderId: orderA13.id,
      visitId: visitA13.id,
      contractVersion: 1,
      code: "WATER",
      title: "清洁并换水",
      instruction: "清洗水碗并换新水",
      requiredEvidence: [],
      verificationQuestions: [],
      status: "SUBMITTED",
      fulfillmentState: "EVIDENCE_SUPPORTED",
      submittedAt: new Date(Date.now() - 65 * 60_000),
    },
  });
  await db.reportV13.create({
    data: {
      orderId: orderA13.id,
      contractVersion: 1,
      version: 1,
      status: "ACCEPTED",
      acceptedBy: owner.id,
      acceptedAt: new Date(Date.now() - 50 * 60_000),
      snapshot: {
        orderId: orderA13.id,
        contractVersion: 1,
        items: [{ taskId: taskA13.id, evidenceIds: [], verificationIds: [], issueIds: [], fulfillmentState: "EVIDENCE_SUPPORTED" }],
        state: "ACCEPTED",
        generatedAt: new Date(Date.now() - 55 * 60_000).toISOString(),
        summary: "已完成基础换水与观察。",
        generationMode: "rule",
      },
    },
  });

  const ownerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ownerPage = await ownerCtx.newPage();
  const adminPage = await adminCtx.newPage();
  const ownerErrors: string[] = [];
  const adminErrors: string[] = [];
  ownerPage.on("pageerror", (e) => ownerErrors.push(e.message));
  adminPage.on("pageerror", (e) => adminErrors.push(e.message));

  let complaintId = "";
  const walletBeforeAll = (await db.user.findUniqueOrThrow({ where: { id: owner.id }, select: { walletCents: true } })).walletCents;

  try {
    await loginDemoViaForm(ownerPage, "A");
    await loginAdmin(adminPage);

    // ── A11: 接单前取消（直接生效、原因与主体一致、未发生扣款、未执行阶段不显示已完成）──
    const cancelA11Res = await ownerPage.request.post(`/api/orders/${orderA11.id}/actions`, {
      headers: { "Idempotency-Key": `${suffix}-a11-cancel` },
      data: { action: "CANCEL_REQUEST", reason: "行程临时改期，服务方尚未接单先取消" },
    });
    expect(cancelA11Res.ok()).toBe(true);
    expect((await db.order.findUniqueOrThrow({ where: { id: orderA11.id } })).status).toBe("CANCELLED");
    expect(await db.walletEntry.count({ where: { orderId: orderA11.id } })).toBe(0);

    await ownerPage.goto(`/mobile/service?orderId=${encodeURIComponent(orderA11.id)}`);
    await expect(ownerPage.locator('[data-testid="owner-order-progress"]')).toBeVisible({ timeout: 15_000 });
    await expect(ownerPage.locator("#main-content")).toContainText("订单已取消");
    await expect(ownerPage.locator("#main-content")).toContainText("行程临时改期");
    await expect(ownerPage.locator("#main-content")).not.toContainText("已到达并开始服务");
    expect(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await adminPage.goto(`/admin/orders/${orderA11.id}`);
    await expect(adminPage.getByText("订单已取消，保留此前的服务及处理记录。")).toBeVisible();

    // ── A12: 履约中取消/现场中止（主人发起申请 → 后台审批同意 → 保留已执行签到与任务记录）──
    const cancelA12Req = await ownerPage.request.post(`/api/orders/${orderA12.id}/actions`, {
      headers: { "Idempotency-Key": `${suffix}-a12-req` },
      data: { action: "CANCEL_REQUEST", reason: "家中突发情况需要现场中止剩余项目" },
    });
    expect(cancelA12Req.ok()).toBe(true);
    // Must stay IN_PROGRESS until admin/participant approves.
    expect((await db.order.findUniqueOrThrow({ where: { id: orderA12.id } })).status).toBe("IN_PROGRESS");

    await adminPage.goto(`/admin/orders/${orderA12.id}`);
    await expect(adminPage.getByRole("heading", { name: "取消申请" })).toBeVisible();
    await expect(adminPage.getByText("家中突发情况需要现场中止剩余项目")).toBeVisible();
    await adminPage.getByLabel(/处理理由/).fill("核对现场沟通后同意中止订单，保留已完成喂食记录");
    await adminPage.getByRole("button", { name: "同意取消" }).click();
    await expect(adminPage.getByText("已同意")).toBeVisible({ timeout: 15_000 });
    await expect(adminPage.getByText("订单已取消，保留此前的服务及处理记录。")).toBeVisible();

    expect((await db.order.findUniqueOrThrow({ where: { id: orderA12.id } })).status).toBe("CANCELLED");
    // Executed task & visit check-in MUST remain intact, never erased.
    const keptTask = await db.taskV13.findUniqueOrThrow({ where: { id: taskA12.id } });
    expect(keptTask.status).toBe("SUBMITTED");
    const keptVisit = await db.visitV13.findUniqueOrThrow({ where: { id: visitA12.id } });
    expect(keptVisit.checkinAt).not.toBeNull();

    await ownerPage.goto(`/mobile/service?orderId=${encodeURIComponent(orderA12.id)}`);
    await expect(ownerPage.locator("#main-content")).toContainText("订单已取消");
    await expect(ownerPage.locator("#main-content")).toContainText("按约定喂食");

    // ── A13 & A14: 完成后模拟付款 → 提交售后 → 后台受理 → 批准部分退款(预留) → 执行模拟返还 → 主人结案 ──
    const payRes = await ownerPage.request.post(`/api/orders/${orderA13.id}/pay`);
    expect(payRes.ok()).toBe(true);
    const paidBalance = (await db.user.findUniqueOrThrow({ where: { id: owner.id }, select: { walletCents: true } })).walletCents;
    expect(paidBalance).toBe(walletBeforeAll - 8_000);

    const compRes = await ownerPage.request.post("/api/complaints", {
      data: {
        orderId: orderA13.id,
        category: "SERVICE_INCOMPLETE",
        description: "水碗边缘仍有残留未彻底冲洗，申请部分模拟返还",
        mediaIds: [],
        requestedResolution: "退还部分服务费用 20 元",
        idempotencyKey: `${suffix}-a13-create`,
      },
    });
    expect(compRes.status()).toBe(201);
    complaintId = ((await compRes.json()).data.complaint as { id: string }).id;

    await adminPage.goto(`/admin/complaints/${complaintId}`);
    await expect(adminPage.getByRole("heading", { name: /服务未完成或缩水/ })).toBeVisible({ timeout: 15_000 });
    await adminPage.getByRole("button", { name: "受理投诉" }).click();
    await expect(adminPage.getByText("已受理并指派给当前管理员")).toBeVisible({ timeout: 15_000 });

    // A14 guard: over-refund (> ¥80.00) must be rejected before submission.
    await adminPage.getByLabel("处理方式").selectOption("REFUND_PARTIAL");
    await adminPage.getByLabel("退款金额（元）").fill("99.00");
    await adminPage.getByLabel("给双方的答复").fill("测试超额退款校验");
    await adminPage.getByRole("button", { name: "提交人工结论" }).click();
    await expect(adminPage.locator(".admin-alert.error")).toContainText("退款金额不能超过可退余额");

    // Approve partial simulated refund ¥20.00 (reserves only, does NOT credit wallet yet).
    await adminPage.getByLabel("退款金额（元）").fill("20.00");
    await adminPage.getByLabel("给双方的答复").fill("核实后部分成立，批准模拟部分返还 20 元");
    await adminPage.getByRole("button", { name: "提交人工结论" }).click();
    await expect(adminPage.getByText(/退款已批准 ¥20\.00，尚未入账/)).toBeVisible({ timeout: 15_000 });
    expect((await db.user.findUniqueOrThrow({ where: { id: owner.id }, select: { walletCents: true } })).walletCents).toBe(paidBalance);

    // Execute simulated refund separately -> exact +2000 cents credited once.
    await adminPage.getByRole("button", { name: "执行模拟返还" }).click();
    await expect(adminPage.getByText(/模拟返还已入账 ¥20\.00/)).toBeVisible({ timeout: 15_000 });
    expect((await db.user.findUniqueOrThrow({ where: { id: owner.id }, select: { walletCents: true } })).walletCents).toBe(paidBalance + 2_000);
    expect(await db.walletEntry.count({ where: { orderId: orderA13.id, kind: { startsWith: "ORDER_REFUND:" } } })).toBe(1);

    // Owner confirms & closes complaint; original COMPLETED status & ACCEPTED report stay intact.
    const closeRes = await ownerPage.request.post(`/api/complaints/${complaintId}/confirm`, {
      data: { idempotencyKey: `${suffix}-a13-close` },
    });
    expect(closeRes.ok()).toBe(true);
    expect((await db.complaint.findUniqueOrThrow({ where: { id: complaintId } })).status).toBe("CLOSED");
    expect((await db.order.findUniqueOrThrow({ where: { id: orderA13.id } })).status).toBe("COMPLETED");

    // Mobile order detail reflects completed facts + closed aftersales + simulated refund ¥20.00.
    await ownerPage.goto(`/mobile/service?orderId=${encodeURIComponent(orderA13.id)}`);
    await expect(ownerPage.locator("#main-content")).toContainText("售后投诉");
    await ownerPage.getByRole("button", { name: "订单详情 ›" }).click();
    await ownerPage.getByRole("tab", { name: "费用与付款" }).click();
    await expect(ownerPage.locator("#main-content")).toContainText("模拟返还 ¥20.00");
    await expect(ownerPage.locator("#main-content")).toContainText("已入账");
    expect(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    expect(ownerErrors).toEqual([]);
    expect(adminErrors).toEqual([]);
  } finally {
    await ownerCtx.close();
    await adminCtx.close();
    // Clean up only our created records and restore owner demo wallet cleanly.
    if (complaintId) await db.complaint.delete({ where: { id: complaintId } }).catch(() => undefined);
    await db.walletEntry.deleteMany({ where: { orderId: { in: [orderA11.id, orderA12.id, orderA13.id] } } }).catch(() => undefined);
    await db.user.update({ where: { id: owner.id }, data: { walletCents: walletBeforeAll } }).catch(() => undefined);
    for (const id of [orderA11.id, orderA12.id, orderA13.id]) {
      await db.order.delete({ where: { id } }).catch(() => undefined);
    }
    await db.$disconnect();
  }
});
