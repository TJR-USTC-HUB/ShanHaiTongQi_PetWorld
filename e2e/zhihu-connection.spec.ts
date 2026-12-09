import { expect, test } from "@playwright/test";

test("知乎资料入口要求站内登录，数据接口拒绝匿名读取", async ({ page }) => {
  await page.goto("/integrations/zhihu");
  await expect(page).toHaveURL(/\/login\?next=/);
  const response = await page.request.get("/api/auth/zhihu/data/contents");
  expect(response.status()).toBe(401);
  expect((await response.json()).error.code).toBe("UNAUTHORIZED");
});

test("手机端我的可进入知乎连接，无凭据时显示未就绪，不伪造内容", async ({ page }) => {
  expect(await page.request.post("/api/auth/demo", { data: { demoKey: "A" } })).toBeOK();
  await page.goto("/mobile/me");
  await page.getByRole("link", { name: /连接知乎资料/ }).click();
  await expect(page.getByRole("heading", { name: "连接你的知乎资料" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "前往知乎授权" })).toBeDisabled({ timeout: 15_000 });
  await expect(page.getByText("尚未连接知乎", { exact: true })).toBeVisible();
  expect((await page.request.get("/api/auth/zhihu/data/contents")).status()).toBe(401);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
