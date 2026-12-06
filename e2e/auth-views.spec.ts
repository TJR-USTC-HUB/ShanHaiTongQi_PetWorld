import { expect, test, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

async function expectLoginReturn(page: Page, target: string) {
  await expect(page).toHaveURL(/\/login\?next=/);
  const actual = new URL(page.url());
  const next = actual.searchParams.get("next");
  expect(next).toBeTruthy();
  const intended = new URL(target, actual.origin);
  const returned = new URL(next!, actual.origin);
  expect(returned.origin).toBe(actual.origin);
  expect(returned.pathname).toBe(intended.pathname);
  returned.searchParams.sort();
  intended.searchParams.sort();
  expect(returned.search).toBe(intended.search);
  await expect(page.getByLabel("手机号", { exact: true })).toBeVisible();
}

function isOwnerHistory(url: string) {
  const parsed = new URL(url);
  return parsed.pathname === "/api/me/history" && parsed.searchParams.get("mode") === "owner";
}

test("未登录的个人页面回登录，保留手机端页面和会话目标", async ({ page }) => {
  for (const [legacy, target] of [
    ["/pets", "/mobile?view=archive"],
    ["/calendar", "/mobile?view=archive"],
    ["/me", "/mobile?view=profile"],
    ["/assistant?conversationId=history-session", "/mobile?view=publish&conversationId=history-session"],
  ]) {
    await page.goto(legacy);
    await expectLoginReturn(page, target);
  }
});

test("重新登录后回档案，我的显示真实账号且退出使会话失效", async ({ page }) => {
  await page.goto("/pets");
  await expectLoginReturn(page, "/mobile?view=archive");
  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/mobile\?view=archive$/);
  await expect(page.getByRole("heading", { name: "小鱼干存折", exact: true })).toBeVisible();
  await page.locator("#app-nav").getByRole("button", { name: "我的", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\?view=profile$/);
  await expect(page.getByRole("heading", { name: "我的手账屋", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "演示用户 A", exact: true })).toBeVisible();
  await expect(page.locator("#role-pill")).toHaveText("主人");
  await expect(page.getByRole("button", { name: "切换身份", exact: true })).toBeVisible();
  await expect(page.locator("#main-content").getByRole("link", { name: /已保存.*管理/ })).toHaveAttribute("href", "/addresses?next=%2Fmobile");
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByLabel("手机号", { exact: true })).toBeVisible();
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  await page.goto("/calendar");
  await expectLoginReturn(page, "/mobile?view=archive");
  await expect(page.getByRole("heading", { name: "小鱼干存折", exact: true })).toHaveCount(0);
});

test("历史加载失败展示重试，成功后才展示历史或真实空态", async ({ page }) => {
  const target = "/mobile?view=profile";
  await page.goto(`/login?next=${encodeURIComponent(target)}`);
  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/mobile\?view=profile$/);
  await expect(page.getByRole("heading", { name: "我的手账屋", exact: true })).toBeVisible();
  let reads = 0;
  await page.route((url) => isOwnerHistory(url.href), async (route) => {
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "历史服务暂不可用" } }) });
    return route.continue();
  });
  await page.getByRole("button", { name: /历史会话|历史记录/ }).click();
  const drawer = page.locator("#history-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("alert")).toContainText("历史服务暂不可用");
  const empty = drawer.locator("[data-history-empty]");
  await expect(empty).toHaveCount(0);
  const retry = drawer.getByRole("button", { name: /重试/ });
  const successfulRead = page.waitForResponse((response) => isOwnerHistory(response.url()) && response.ok());
  await retry.click();
  await successfulRead;
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("alert")).toHaveCount(0);
  await expect(drawer.getByText("正在读取历史记录", { exact: true })).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  const historyLink = drawer.locator('[data-history-item]').first();
  await expect(empty.or(historyLink).first()).toBeVisible();
  expect(reads).toBe(2);
});

test("旧目录引导回发需求，会话在页面打开期间失效时回登录", async ({ page }) => {
  await page.goto("/service");
  await expectLoginReturn(page, "/mobile?view=publish");
  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/mobile\?view=publish$/);
  await expect(page.getByRole("heading", { name: "跟小栖说一声", exact: true })).toBeVisible();
  await page.goto("/mobile?view=profile");
  await expect(page.getByRole("heading", { name: "演示用户 A", exact: true })).toBeVisible();
  const history = page.getByRole("button", { name: /历史会话|历史记录/ });
  await expect(history).toBeEnabled();
  await page.context().clearCookies();
  await history.click();
  await expectLoginReturn(page, "/mobile?view=profile");
});
