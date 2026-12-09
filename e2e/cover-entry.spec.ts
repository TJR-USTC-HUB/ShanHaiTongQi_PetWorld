import { expect, test } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

test("未登录访客先看封面，跳过/按键进入登录，登录后回到手机端", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("region", { name: "山海同栖开屏动画" })).toBeVisible();
  await expect(page.getByRole("button", { name: /跳过/ })).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login\?next=%2Fmobile%2Fhome$/);

  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/mobile\/home$/);
  await expect(page.locator("#role-pill")).toHaveText("主人");

  // 已登录的人再打开根地址，跳过登录直接进手机端首页。
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/mobile\/home$/, { timeout: 10_000 });
});

/** 手机端点击或跳过开屏动画可以进入登录页。 */
test("触屏点击开屏封面可以进入登录页", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("region", { name: "山海同栖开屏动画" })).toBeVisible();
    await page.getByRole("button", { name: /跳过/ }).tap();
    await expect(page).toHaveURL(/\/login\?next=%2Fmobile%2Fhome$/, { timeout: 10_000 });
  } finally {
    await context.close();
  }
});
