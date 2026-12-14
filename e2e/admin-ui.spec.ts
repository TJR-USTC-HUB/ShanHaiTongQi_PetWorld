import { expect, test } from "@playwright/test";

test("用户会话不能进入独立人工后台；管理员可审核并查看三类工作区", async ({ page }) => {
  const username = process.env.ADMIN_BOOTSTRAP_USERNAME;
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  expect(username).toBeTruthy();
  expect(password).toBeTruthy();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`137${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill(process.env.DEV_OTP_CODE ?? "246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/home$/);
  await expect(page.locator("#main-content")).toContainText("山海同栖");
  const create = await page.request.post("/api/provider-applications", { data: {
    serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"],
    priceText: "测试报价 80 元/次", bio: "人工后台浏览器测试申请。", linkedPublicPetIds: [],
  } });
  expect(create.ok(), `提交申请状态 ${create.status()}`).toBe(true);
  const applicationId: string = (await create.json()).data.application.id;

  await page.goto("/admin/reviews");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByLabel("用户名").fill(username!);
  await page.getByLabel("密码").fill(password!);
  await page.getByRole("button", { name: "登录后台" }).click();
  await expect(page).toHaveURL(/\/admin\/reviews$/);
  await expect(page.getByRole("heading", { name: "宠托师审核", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "售后投诉" })).toBeVisible();
  await page.getByRole("link", { name: "运营总览" }).click();
  await expect(page.getByRole("heading", { name: "运营总览" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "近 7 日新增订单" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: /待审核申请/ })).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "experiments/admin-dashboard-390.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "experiments/admin-dashboard-1440.png" });
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/admin/reviews/${encodeURIComponent(applicationId)}`);
  await expect(page.getByRole("heading", { name: "宠托师审核详情" })).toBeVisible();
  await page.getByLabel("处理原因").fill("请补充有效的体检报告与出具日期。");
  await page.getByRole("button", { name: "退回补充" }).click();
  await expect(page.getByText("已退回补充，原因已保存")).toBeVisible();
  const detail = await page.request.get(`/api/admin/reviews/${encodeURIComponent(applicationId)}`);
  expect(detail.ok()).toBe(true);
  expect((await detail.json()).data.application.status).toBe("NEEDS_MORE_INFO");

  await page.getByRole("link", { name: "售后投诉" }).click();
  await expect(page.getByRole("heading", { name: "售后投诉" })).toBeVisible();
  await page.getByRole("link", { name: "履约异常" }).click();
  await expect(page.getByRole("heading", { name: "履约异常" })).toBeVisible();
  await expect(page.locator(".admin-issue-board")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "experiments/admin-issues-390.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: "experiments/admin-issues-1440.png" });
});
