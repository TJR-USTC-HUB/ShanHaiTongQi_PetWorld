import { test, expect, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

async function loginDemo(page: Page, key: string) {
  await loginDemoViaForm(page, key as "A" | "B" | "C" | "ADMIN");
  await page.request.post("/api/auth/demo", { data: { demoKey: key } });
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
}
async function loginFresh(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`137${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
}

test("E04：照护者申请进入人工审核并收到补充材料决定", async ({ page }) => {
  await loginFresh(page);
  await page.goto("/sitter/me");
  await page.getByRole("checkbox", { name: "宠物上门基础照护" }).check();
  await page.getByRole("textbox", { name: "价格说明（仅文字）" }).fill("F3 测试价格 88 元/次");
  await page.getByRole("textbox", { name: "经验自述" }).fill("F3 测试经验，仅供资料人工审核。");
  await page.getByRole("button", { name: "提交申请" }).click();
  await expect(page).toHaveURL(/\/mobile\/sitter(?:\?.*)?$/, { timeout: 15_000 });
  await expect(page.locator("#main-content")).toContainText(/人工审核|等待审核|待审核/, { timeout: 15_000 });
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
  await expect(page.getByText("资料缺项（不影响演示审核）：", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "通过", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "通过", exact: true }).click();
  await expect(page.getByText("正式审核通过还需满足这些条件")).toBeVisible();
  await expect(page.getByText(/资料待补：出发点与服务半径/)).toBeVisible();
  await page.screenshot({ path: "experiments/admin-demo-review-gate-390.png", fullPage: true });
  await page.getByRole("button", { name: "仍要演示通过" }).click();
  await expect(page.getByText("演示强制通过：资料或清单未核实，已放行，可接单", { exact: true })).toBeVisible();
  await page.screenshot({ path: "experiments/admin-demo-review-390.png", fullPage: true });
  const approved = await page.request.get(`/api/admin/reviews/${encodeURIComponent(item!.id)}`);
  expect((await approved.json()).data.application).toMatchObject({ status: "APPROVED", isListed: true });
  await page.getByRole("button", { name: "退回补充" }).click();
  await expect(page.getByText("已退回补充，演示操作已记录")).toBeVisible();
  await page.getByRole("button", { name: "不通过" }).click();
  await expect(page.getByText("已记录不通过决定")).toBeVisible();
});

test("E07：旧服务方路径重定向且旧预约接口返回 404", async ({ page }) => {
  await loginDemo(page, "B");
  await page.goto("/service/provider/unknown");
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
  const response = await page.request.post("/api/bookings", { data: {} });
  expect(response.status()).toBe(404);
});

test("首次切换宠托师可填写资料，兼容资料入口可返回主人端", async ({ page }) => {
  await page.goto("/login");
  const phone = `138${String(Date.now()).slice(-8)}`;
  await page.getByLabel("手机号").fill(phone);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
  await page.getByRole("button", { name: "切换身份" }).click();
  await expect(page).toHaveURL(/\/mobile\/sitter$/);
  await expect(page.getByRole("heading", { name: "完善宠托师资料" })).toBeVisible();
  await page.goto("/sitter/me");
  await expect(page).toHaveURL(/\/sitter\/me$/);
  await page.getByRole("button", { name: "返回主人端" }).click();
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
  await expect(page.locator("#role-pill")).toHaveText("主人");
});
