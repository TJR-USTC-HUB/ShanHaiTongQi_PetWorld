import { expect, test } from "@playwright/test";

test("未登录的个人页面回登录，保留原页面和会话目标", async ({ page }) => {
  for (const target of ["/pets", "/calendar", "/me", "/assistant?conversationId=history-session"] ) {
    await page.goto(target);
    await expect(page).toHaveURL(/\/login\?next=/);
    expect(new URL(page.url()).searchParams.get("next")).toBe(target);
    await expect(page.getByRole("button", { name: "进入 A", exact: true })).toBeVisible();
  }
});

test("重新登录后回原页面，我的显示真实账号且退出使会话失效", async ({ page }) => {
  await page.goto("/pets");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  await expect(page).toHaveURL(/\/pets$/);
  await page.getByRole("link", { name: "我的", exact: true }).click();
  await expect(page.getByRole("heading", { name: "演示用户 A", exact: true })).toBeVisible();
  await expect(page.getByText("当前视图：主人", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "主人端", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "管理服务地址", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?next=%2Fme)?$/);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/login\?next=%2Fcalendar/);
  await expect(page.getByText("日历还没有爪印", { exact: true })).toHaveCount(0);
});

test("历史加载失败展示重试，成功后才展示历史或真实空态", async ({ page }) => {
  await page.goto("/login?next=%2Fme");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  await expect(page).toHaveURL(/\/me$/);
  let reads = 0;
  await page.route("**/api/me/history?mode=owner", async (route) => {
    reads += 1;
    if (reads === 1) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "历史服务暂不可用" } }) });
    else await route.continue();
  });
  await page.getByRole("button", { name: "历史会话", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "历史记录" });
  await expect(drawer.getByRole("alert")).toContainText("历史服务暂不可用");
  await expect(drawer.getByText("还没有历史会话", { exact: true })).toHaveCount(0);
  await drawer.getByRole("button", { name: "重试历史记录", exact: true }).click();
  await expect(drawer.getByRole("alert")).toHaveCount(0);
  await expect(drawer.getByText("正在读取历史记录", { exact: true })).toHaveCount(0);
  expect(reads).toBe(2);
});

test("旧目录引导回对话，会话在页面打开期间失效时回登录", async ({ page }) => {
  await page.goto("/service");
  await expect(page).toHaveURL(/\/login\?next=%2Fassistant$/);
  await expect(page.getByRole("button", { name: "进入 A", exact: true })).toBeVisible();
  await page.goto("/login?next=%2Fme");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  await expect(page).toHaveURL(/\/me$/);
  const historyButton = page.getByRole("button", { name: "历史会话", exact: true });
  await expect(historyButton).toBeEnabled();
  await expect(page.getByRole("banner")).toHaveAttribute("data-session-state", "authenticated");
  await page.context().clearCookies();
  await historyButton.click();
  await expect(page).toHaveURL(/\/login\?next=%2Fme/);
});
