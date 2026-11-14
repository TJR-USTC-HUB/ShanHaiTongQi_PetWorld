import { test, expect, type Page } from "@playwright/test";

async function loginDemo(page: Page, key: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: `进入 ${key}`, exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
}

test("E04：申请照护者、管理员通过后进入目录", async ({ page }) => {
  await loginDemo(page, "B");
  await page.goto("/service/become-provider");
  await page.getByRole("checkbox", { name: "上门喂养" }).check();
  await page.getByRole("textbox", { name: "价格说明（仅文字）" }).fill("F3 测试价格 88 元/次");
  await page.getByRole("textbox", { name: "经验自述" }).fill("F3 测试经验，仅供资料人工审核。");
  await page.getByRole("button", { name: "提交申请" }).click();
  await expect(page.getByText("已提交，当前状态：资料人工审核。")).toBeVisible();
  await loginDemo(page, "ADMIN");
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "管理后台" })).toBeVisible();
  await page.getByRole("button", { name: "通过" }).first().click();
  await expect(page.getByText("暂无待审核资料")).toBeVisible();

  await loginDemo(page, "B");
  await page.goto("/service");
  await expect(page.getByText("F3 测试价格 88 元/次")).toBeVisible();
  await expect(page.getByText("资料人工审核").first()).toBeVisible();
});

test("E07：示例商家来源清楚，无账号商家不能预约", async ({ page }) => {
  await loginDemo(page, "B");
  const response = await page.request.get("/api/providers?type=business");
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  const providers = body.data.providers as Array<{ id: string; businessName: string; hasBookingAccount: boolean; isExample: boolean }>;
  const bound = providers.find((provider) => provider.businessName === "山野照护示例店");
  const unbound = providers.find((provider) => provider.businessName === "未开通在线接单示例店");
  expect(bound?.isExample).toBe(true);
  expect(unbound?.isExample).toBe(true);
  expect(bound?.hasBookingAccount).toBe(true);
  expect(unbound?.hasBookingAccount).toBe(false);
  if (!bound || !unbound) throw new Error("seed providers missing");

  await page.goto(`/service/provider/${bound.id}`);
  await expect(page.getByText("专业商家")).toBeVisible();
  await expect(page.getByText("示例资料")).toBeVisible();
  await expect(page.getByRole("link", { name: "进入预约" })).toBeVisible();
  await expect(page.getByRole("link", { name: /团子/ })).toBeVisible();
  await expect(page.getByText(/支付|付款/)).toHaveCount(0);

  await page.goto(`/service/provider/${unbound.id}`);
  await expect(page.getByText("该商家暂未开通在线接单（示例资料）").last()).toBeVisible();
  await expect(page.getByRole("link", { name: "进入预约" })).toHaveCount(0);
  const bookingResponse = await page.request.post("/api/bookings", { data: { providerId: unbound.id } });
  expect(bookingResponse.status()).toBe(403);
});

test("首次切换宠托师身份会先完成注册并进入任务工作台", async ({ page }) => {
  await page.goto("/login");
  const phone = `138${String(Date.now()).slice(-8)}`;
  await page.getByLabel("手机号").fill(phone);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.goto("/assistant");
  await page.getByRole("button", { name: "切换身份" }).click();
  await page.getByRole("button", { name: "宠托师" }).click();
  await expect(page).toHaveURL(/\/service\/become-provider$/);
  await page.getByRole("link", { name: "返回主人端" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await page.goto("/service/become-provider");
  await page.getByRole("checkbox", { name: "上门喂养" }).check();
  await page.getByRole("textbox", { name: "价格说明（仅文字）" }).fill("80 元/次");
  await page.getByRole("textbox", { name: "经验自述" }).fill("有猫咪照护经验。");
  await page.getByRole("button", { name: "提交申请" }).click();
  await expect(page).toHaveURL(/\/service\/tasks\?registered=1$/);
  await expect(page.getByText("资料人工审核中")).toBeVisible();
  await expect(page.getByRole("heading", { name: "推荐任务" })).toBeVisible();
  await page.getByRole("button", { name: "切换身份" }).click();
  await page.getByRole("button", { name: "主人" }).click();
  await expect(page).toHaveURL(/\/assistant$/);

  // Keep the shared demo database deterministic for a later e2e run.
  await page.request.post("/api/auth/demo", { data: { demoKey: "ADMIN" } });
  const pendingResponse = await page.request.get("/api/admin/providers");
  expect(pendingResponse.ok()).toBeTruthy();
  const pendingBody = await pendingResponse.json() as { data: { applications: Array<{ id: string; status: string }> } };
  for (const application of pendingBody.data.applications.filter((item) => item.status === "pending")) {
    const review = await page.request.post(`/api/admin/provider-applications/${application.id}/review`, { data: { status: "approved", reviewReason: "e2e 清理" } });
    expect(review.ok()).toBeTruthy();
  }
});
