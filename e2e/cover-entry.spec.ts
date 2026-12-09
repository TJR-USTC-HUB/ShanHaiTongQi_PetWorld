import { expect, test } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

test("未登录访客先看封面，上滑进入登录，登录后回到手机端", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("山海同栖封面，上滑或点击进入登录界面")).toBeVisible();
  await expect(page.getByText("上滑进入登录界面")).toBeVisible();

  await page.keyboard.press("ArrowUp");
  await expect(page).toHaveURL(/\/login\?next=%2Fmobile$/);

  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/mobile\/home$/);
  await expect(page.locator("#role-pill")).toHaveText("主人");

  // 已登录的人再打开根地址，不再看封面，直接进手机端。
  await page.goto("/");
  await expect(page).toHaveURL(/\/mobile\/home$/);
});

/** 手机上用手指上滑：触摸默认会被浏览器当成页面滚动（pointercancel），封面必须自己接管手势。 */
test("触屏手指上滑封面可以进入登录页", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.goto("/");
    await expect(page.getByText("上滑进入登录界面")).toBeVisible();
    const session = await context.newCDPSession(page);
    const point = (y: number) => [{ x: 195, y, id: 1 }];
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(700) });
    for (const y of [660, 600, 540, 480, 420, 360]) await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(y) });
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page).toHaveURL(/\/login\?next=%2Fmobile$/, { timeout: 10_000 });
  } finally {
    await context.close();
  }
});
