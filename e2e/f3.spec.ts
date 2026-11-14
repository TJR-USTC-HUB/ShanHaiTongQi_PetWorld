import { test, expect, type Page } from "@playwright/test";

async function loginDemo(page: Page, key: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: `进入 ${key}`, exact: true }).click();
  await page.request.post("/api/auth/demo", { data: { demoKey: key } });
  await expect(page).toHaveURL(/\/assistant$/);
}
async function loginFresh(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`137${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
}

test("E04：申请照护者进入新资料页", async ({ page }) => {
  await loginFresh(page);
  await page.goto("/sitter/me");
  await page.getByRole("checkbox", { name: "猫咪上门基础照护" }).check();
  await page.getByRole("textbox", { name: "价格说明（仅文字）" }).fill("F3 测试价格 88 元/次");
  await page.getByRole("textbox", { name: "经验自述" }).fill("F3 测试经验，仅供资料人工审核。");
  await page.getByRole("button", { name: "提交申请" }).click();
  await expect(page.getByText("已提交，当前状态：资料人工审核。" )).toBeVisible();
});

test("E07：旧服务方路径重定向且旧预约接口返回 404", async ({ page }) => {
  await loginDemo(page, "B");
  await page.goto("/service/provider/unknown");
  await expect(page).toHaveURL(/\/assistant$/);
  const response = await page.request.post("/api/bookings", { data: {} });
  expect(response.status()).toBe(404);
});

test("首次切换宠托师身份进入新资料页并可返回主人端", async ({ page }) => {
  await page.goto("/login");
  const phone = `138${String(Date.now()).slice(-8)}`;
  await page.getByLabel("手机号").fill(phone);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await page.getByRole("button", { name: "切换身份" }).click();
  await page.getByRole("button", { name: "宠托师" }).click();
  await expect(page).toHaveURL(/\/sitter\/me$/);
  await page.getByRole("link", { name: "返回主人端" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
});
