import { expect, test } from "@playwright/test";

test("后台“AI 用量与成本”：未登录不可读；登录后显示 token、估算成本和每单 3 元的投入产出比", async ({ page }) => {
  expect((await page.request.get("/api/admin/usage")).status()).toBe(401);
  await page.goto("/admin/usage");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByLabel("用户名").fill(process.env.ADMIN_BOOTSTRAP_USERNAME!);
  await page.getByLabel("密码").fill(process.env.ADMIN_BOOTSTRAP_PASSWORD!);
  await page.getByRole("button", { name: "登录后台" }).click();
  await page.getByRole("link", { name: "AI 用量与成本" }).click();
  await expect(page.getByTestId("admin-usage")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("usage-total-tokens")).toHaveText(/\d/);
  await expect(page.getByTestId("usage-assumed")).toContainText("综合投入产出比（倍数）");
  await expect(page.getByTestId("usage-assumed")).toContainText("SIMULATED · 平台服务费");
  await expect(page.getByTestId("usage-assumed")).toContainText("毛利覆盖率 = 平台服务费产出 ÷ AI 成本 × 100%");
  // 用量接口不会把密钥或用户内容带出来
  const body = JSON.stringify((await (await page.request.get("/api/admin/usage")).json()));
  expect(body).not.toMatch(/sk-|API_KEY|message|prompt/i);
});
