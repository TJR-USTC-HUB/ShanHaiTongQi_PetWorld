import { randomUUID } from "node:crypto";
import { loginDemoViaForm } from "./support/demo-login";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

test("后台按 Order ID 只读查询订单与时间线，普通用户不可访问且不泄露详细地址", async ({ page }) => {
  const db = new PrismaClient();
  const owner = await db.user.findUniqueOrThrow({ where: { demoKey: "A" } });
  const pet = await db.pet.findUniqueOrThrow({ where: { slug: "naitang-demo" } });
  const sensitive = `仅测试地址-${randomUUID()}`;
  const order = await db.order.create({ data: {
    source: "PLATFORM_MATCHED", ownerId: owner.id, petId: pet.id, status: "DRAFT", district: "海淀区",
    serviceAddressSnapshot: { city: "北京市", district: "海淀区", detail: sensitive },
  } });
  await db.orderEventV13.create({ data: { orderId: order.id, eventType: "ORDER_CREATED", actorId: owner.id, payload: { address: sensitive, source: "test" }, traceId: `tr_${randomUUID()}`, idempotencyKey: randomUUID() } });

  try {
    await loginDemoViaForm(page, "ADMIN");
    await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
    const unauthorized = await page.request.get("/api/admin/orders");
    expect(unauthorized.status()).toBe(401);
    await page.goto("/admin/orders");
    await expect(page).toHaveURL(/\/admin\/login$/);

    await page.getByLabel("用户名").fill(process.env.ADMIN_BOOTSTRAP_USERNAME!);
    await page.getByLabel("密码").fill(process.env.ADMIN_BOOTSTRAP_PASSWORD!);
    await page.getByRole("button", { name: "登录后台" }).click();
    const orderNavigation = page.getByRole("link", { name: "订单管理" });
    await expect(orderNavigation).toBeVisible({ timeout: 15_000 });
    await orderNavigation.click();
    await expect(page.getByRole("heading", { name: "订单查询" })).toBeVisible();
    await page.getByLabel("搜索订单或参与人").fill(order.id);
    await page.getByRole("button", { name: "应用筛选" }).click();
    const orderLink = page.locator(`a[href^="/admin/orders/${order.id}"]`);
    await expect(orderLink).toBeVisible();
    await orderLink.click();
    await expect(page.getByRole("heading", { name: "订单详情" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "真实业务进度" })).toBeVisible();
    await expect(page.getByText("服务尚未开始，暂无上门任务和现场图片。")).toBeVisible();
    await expect(page.getByRole("heading", { name: "路演演示进度" })).toBeVisible();
    await page.getByLabel("选择演示状态").selectOption("COMPLETED");
    await page.getByRole("button", { name: "记录演示状态" }).click();
    await expect(page.getByText(/当前演示状态：已完成/)).toBeVisible();
    expect((await (await page.request.get(`/api/admin/orders/${order.id}`)).json()).data.order.status).toBe("DRAFT");
    await expect(page.getByText(`订单编号：${order.id}`)).toBeVisible();
    await expect(page.getByText("订单已创建", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "查看资料并记录操作" }).click();
    await expect(page.getByText(sensitive)).toBeVisible();
    expect(await db.adminActionLog.count({ where: { targetType: "Order", targetId: order.id, action: "ORDER_CONTACT_VIEW" } })).toBeGreaterThan(0);
    const detail = await page.request.get(`/api/admin/orders/${order.id}`);
    const timeline = await page.request.get(`/api/admin/orders/${order.id}/timeline`);
    expect(detail.ok()).toBe(true); expect(timeline.ok()).toBe(true);
    expect(JSON.stringify(await detail.json())).not.toContain(sensitive);
    expect(JSON.stringify(await timeline.json())).not.toContain(sensitive);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "experiments/admin-order-390.png" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: "experiments/admin-order-1440.png" });
  } finally {
    await db.adminActionLog.deleteMany({ where: { targetType: "Order", targetId: order.id, action: "ORDER_CONTACT_VIEW" } });
    await db.order.delete({ where: { id: order.id } });
    await db.$disconnect();
  }
});
