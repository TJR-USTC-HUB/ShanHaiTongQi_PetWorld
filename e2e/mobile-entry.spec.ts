import { expect, test } from "@playwright/test";
import sharp from "sharp";

test("手机端未登录跳转保留公网来源和手机端返回路径", async ({ request }) => {
  const response = await request.get("/mobile", {
    maxRedirects: 0,
    headers: {
      "x-forwarded-host": "review.example.com",
      "x-forwarded-proto": "https",
    },
  });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toBe("/login?next=%2Fmobile%2Fhome");
  expect(response.headers()["cache-control"]).toBe("private, no-store");
  const profile = await request.get("/mobile/me", { maxRedirects: 0 });
  expect(profile.status()).toBe(307);
  expect(profile.headers().location).toBe("/login?next=%2Fmobile%2Fme");
});

test("旧手机页面统一进入手账手机端，登录与刷新保留对应功能", async ({ page }) => {
  expect((await page.request.post("/api/auth/demo", { data: { demoKey: "A" } })).ok()).toBe(true);
  expect((await page.request.post("/api/auth/view-mode", { data: { mode: "owner" } })).ok()).toBe(true);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  for (const [legacy, section, title] of [
    ["/assistant", "publish", "跟小栖说一声"],
    ["/me", "me", "我的手账屋"],
    ["/pets", "archive", "小鱼干存折"],
    ["/calendar", "service", "我的订单"],
  ]) {
    await page.goto(legacy);
    await expect(page).toHaveURL(new RegExp(`/mobile/${section}$`));
    if (section === "archive") await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    else await expect(page.locator("#main-content")).toContainText(title);
    await expect(page.locator("#app-nav")).toContainText("发需求");
    await expect(page.locator(".app-frame .bottom-nav")).toHaveCount(0);
  }
  await page.goto("/me");
  await page.reload();
  await expect(page.locator("#main-content")).toContainText("我的手账屋");
  await page.getByRole("button", { name: "切换身份", exact: true }).click();
  await expect(page.locator("#role-pill")).toHaveText("宠托师");
  await page.goto("/me");
  await expect(page).toHaveURL(/\/mobile\/sitter$/);
  await expect(page.locator("#role-pill")).toHaveText("宠托师");
  await expect(page.locator("#app-nav")).toContainText("任务线");
  await expect(page.locator("#main-content")).not.toContainText("正在加载资料");
  await page.getByRole("button", { name: "切换身份", exact: true }).click();
  await expect(page.locator("#role-pill")).toHaveText("主人");
  expect(errors).toEqual([]);
});

test("正式手机端沿用线稿并持久切换主人和宠托师", async ({ page }) => {
  const login = await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  expect(login.ok()).toBe(true);
  expect((await page.request.post("/api/auth/view-mode", { data: { mode: "owner" } })).ok()).toBe(true);

  await page.goto("/");
  await expect(page).toHaveURL(/\/mobile\/home$/, { timeout: 10_000 });
  await expect(page.locator("#main-content")).toContainText("山海同栖");
  await expect(page.locator("#main-content")).not.toContainText("林溪");
  await expect(page.locator("#role-pill")).toHaveText("主人");

  await page.getByRole("button", { name: "切换身份" }).click();
  await expect(page.locator("#role-pill")).toHaveText("宠托师");
  await expect(page.locator("#main-content")).toContainText("可接任务");
  await page.reload();
  await expect(page.locator("#role-pill")).toHaveText("宠托师");

  await page.getByRole("button", { name: "切换身份" }).click();
  await expect(page.locator("#role-pill")).toHaveText("主人");
  await page.reload();
  await expect(page.locator("#role-pill")).toHaveText("主人");
});

test("手机端可搜索并切换宠物，订单卡片直达同一单详情", async ({ page }) => {
  const login = await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  expect(login.ok()).toBe(true);

  const pets = [
    { id: "pet-one", name: "奶糖", species: "猫", profile: { diet: "定量喂食" }, avatarMediaId: null as string | null },
    { id: "pet-two", name: "团子", species: "猫", profile: { diet: "正常喂食" }, avatarMediaId: null as string | null },
    { id: "pet-three", name: "小麦", species: "狗", profile: {}, avatarMediaId: null as string | null },
  ];
  const orders = [
    { id: "order-one", status: "COMPLETED", createdAt: "2026-11-14T08:00:00.000Z", priceCents: 6000, pet: { id: "pet-one", name: "奶糖", species: "猫" } },
    { id: "order-two", status: "COMPLETED", createdAt: "2026-11-15T08:00:00.000Z", priceCents: 8000, pet: { id: "pet-two", name: "团子", species: "猫" } },
  ];
  const avatarPng = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ef714f" } }).png().toBuffer();
  let avatarUploads = 0;
  let avatarLinks = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ data }) });
    if (path === "/api/auth/me") return json({ user: { id: "owner-one", displayName: "测试主人" } });
    if (path === "/api/auth/view-mode") return json({ mode: "owner" });
    if (path === "/api/media" && route.request().method() === "POST") { avatarUploads += 1; return json({ media: { id: "media-two" } }, 201); }
    if (path === "/api/pets/pet-two/avatar" && route.request().method() === "PATCH") {
      expect(route.request().postDataJSON()).toEqual({ mediaId: "media-two" });
      avatarLinks += 1; pets[1].avatarMediaId = "media-two";
      return json({ pet: pets[1] });
    }
    if (path === "/api/media/media-two") return route.fulfill({ status: 200, contentType: "image/png", body: avatarPng });
    if (path === "/api/pets") return json({ pets });
    if (path === "/api/addresses") return json({ addresses: [] });
    if (path === "/api/orders") return json({ orders, pagination: { pageCount: 1 } });
    if (path === "/api/conversations") return json({ conversation: null, messages: [] });
    const match = path.match(/^\/api\/orders\/(order-one|order-two)(?:\/(candidates|reports\/details))?$/);
    if (match?.[2] === "candidates") return json({ candidates: [] });
    if (match?.[2] === "reports/details") return json({ details: null });
    if (match) {
      const order = orders.find((item) => item.id === match[1]);
      return json({ order: { ...order, eventsV13: [], visitsV13: [], contractReview: null } });
    }
    return json(null, 404);
  });

  await page.goto("/mobile");
  await expect(page).toHaveURL(/\/mobile\/home$/);
  await page.getByRole("button", { name: "档案" }).click();
  await page.locator("[data-pet-picker-toggle]").click();
  await page.locator("[data-pet-picker-search]").fill("团子");
  await expect(page.locator("[data-pet-option]:visible")).toHaveCount(1);
  await page.locator('[data-pet-option="pet-two"]').click();
  await expect(page.locator("#main-content")).toContainText("正常喂食");
  await expect(page.locator("#main-content")).not.toContainText("定量喂食");
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "更换团子的照片" }).click();
  await (await chooserPromise).setFiles({ name: "avatar.png", mimeType: "image/png", buffer: avatarPng });
  const preview = page.getByRole("dialog", { name: "确认更换团子的照片" });
  await expect(preview.getByAltText("新照片预览")).toBeVisible();
  await preview.getByRole("button", { name: "确认更换" }).click();
  await expect(page.locator("[data-pet-avatar]")).toHaveAttribute("src", "/api/media/media-two");
  expect(avatarUploads).toBe(1);
  expect(avatarLinks).toBe(1);
  await page.locator("[data-pet-picker-toggle]").click();
  await page.locator('[data-pet-option="pet-one"]').click();
  await expect(page.locator("[data-pet-avatar]")).toHaveCount(0);

  await page.getByRole("button", { name: "我的" }).click();
  await page.getByTestId("me-orders-entry").click();
  await page.locator('[data-order-card="order-two"]').getByRole("button", { name: "查看订单详情" }).click();
  await expect(page).toHaveURL(/\/mobile\/service\?.*orderId=order-two/);
  await expect(page.locator("#main-content")).toContainText("order-two");
  await expect(page.locator("#main-content")).toContainText("团子");

  await page.reload();
  await expect(page).toHaveURL(/\/mobile\/service\?.*orderId=order-two/);
  await expect(page.locator("#main-content")).toContainText("order-two");
  await expect(page.locator("#service-dot")).toBeHidden();
  orders[0].status = "PLAN_REVIEW";
  await page.goto("/mobile");
  await expect(page.locator("#service-dot")).toBeVisible();
  orders.splice(0);
  await page.goto("/mobile");
  await expect(page.locator("#service-dot")).toBeHidden();
});
