import { test, expect, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

async function loginDemo(page: Page, key: string) {
  await loginDemoViaForm(page, key as "A" | "B" | "C" | "ADMIN");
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

test("E04：照护者申请进入人工审核并收到补充材料决定", async ({ page }) => {
  await loginFresh(page);
  await page.goto("/sitter/me");
  await page.getByRole("checkbox", { name: "宠物上门基础照护" }).check();
  await page.getByRole("textbox", { name: "价格说明（仅文字）" }).fill("F3 测试价格 88 元/次");
  await page.getByRole("textbox", { name: "经验自述" }).fill("F3 测试经验，仅供资料人工审核。");
  await page.getByRole("button", { name: "提交申请" }).click();
  await expect(page.getByText("已提交，当前状态：资料人工审核。")).toBeVisible();
  const applicant = (await (await page.request.get("/api/auth/me")).json()).data.user as { id: string };

  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByLabel("用户名").fill(process.env.ADMIN_BOOTSTRAP_USERNAME!);
  await page.getByLabel("密码").fill(process.env.ADMIN_BOOTSTRAP_PASSWORD!);
  await page.getByRole("button", { name: "登录后台" }).click();
  await expect(page).toHaveURL(/\/admin\/reviews$/);
  const list = await page.request.get("/api/admin/reviews?status=PENDING");
  expect(list.ok()).toBe(true);
  const item = ((await list.json()).data.items as Array<{ id: string; applicantId: string }>).find((entry) => entry.applicantId === applicant.id);
  expect(item).toBeDefined();
  await page.goto(`/admin/reviews/${encodeURIComponent(item!.id)}`);
  await expect(page.getByText("待补齐：", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "通过", exact: true })).toBeDisabled();
  await page.getByLabel("处理原因").fill("请补充体检报告与服务出发点。");
  await page.getByRole("button", { name: "退回补充" }).click();
  await expect(page.getByText("已退回补充，原因已保存")).toBeVisible();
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
