import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

test.use({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2 });

const themeTokens = {
  "--bg": "#FFF9F3",
  "--brand": "#F0714F",
  "--trust": "#4F8277",
  "--text": "#3E2C21",
};
const projectFont = /^(PingFang SC|Microsoft YaHei|Noto Sans SC|ZCOOL KuaiLe)$/i;
const serifFallback = /^(Times\b.*|SimSun\b.*|serif)$/i;

async function auditPage(page: Page, route: string, screenshot: string) {
  const migrated: Record<string, string> = { "/assistant": "publish", "/pets": "archive", "/orders": "service", "/me": "me" };
  await expect(page).toHaveURL((url) => migrated[route]
    ? url.pathname === `/mobile/${migrated[route]}`
    : url.pathname === route);
  await expect(page.getByRole("main")).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });

  const audit = await page.evaluate((tokenNames) => {
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    const tokens = Object.fromEntries(tokenNames.map((name) => [
      name, rootStyle.getPropertyValue(name).trim(),
    ]));
    return { tokens, overflow: root.scrollWidth - window.innerWidth };
  }, Object.keys(themeTokens));

  if (!migrated[route]) expect.soft(audit.tokens, `${route} 的主题令牌`).toEqual(themeTokens);
  expect.soft(audit.overflow, `${route} 的横向溢出宽度`).toBeLessThanOrEqual(1);

  const typography = await page.locator("body, button:visible, h1:visible, h2:visible, input:visible")
    .evaluateAll((elements) => elements.filter((element) => element.getRootNode() === document).map((element) => ({
      label: element.getAttribute("aria-label") || element.getAttribute("placeholder")
        || element.textContent?.trim().slice(0, 60) || element.tagName,
      font: getComputedStyle(element).fontFamily,
    })));
  const fontViolations = typography.filter(({ font }) => {
    const families = font.split(",").map((family) => family.trim().replace(/^["']|["']$/g, ""));
    return !families.some((family) => projectFont.test(family))
      || families.some((family) => serifFallback.test(family));
  });
  expect.soft(fontViolations, `${route} 的字体异常`).toEqual([]);

  const shortButtons = await page.locator(
    "button:is(.ui-button, .icon-button, .orders-tab, .task-line-toggle, [type=submit]):visible",
  ).evaluateAll((buttons) => buttons
    .map((button) => ({
      label: button.getAttribute("aria-label") || button.textContent?.trim(),
      height: button.getBoundingClientRect().height,
    }))
    .filter(({ height }) => height < 40));
  expect.soft(shortButtons, `${route} 高度不足 40px 的主要按钮`).toEqual([]);

  await expect.configure({ soft: true }).poll(() => page.locator("img:visible").evaluateAll((images) => images
    .filter((image) => image instanceof HTMLImageElement && (!image.complete || image.naturalWidth <= 0))
    .map((image) => image.getAttribute("alt") || image.getAttribute("src"))),
  { message: `${route} 未加载成功的可见图片` }).toEqual([]);

  await page.screenshot({
    path: join(process.env.UI_AUDIT_OUT_DIR || "test-results/v5-ui-audit", screenshot),
    scale: "device",
    animations: "disabled",
  });
}

test("V5 移动端主流程与视觉巡检", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`${page.url()} ${message.text()}`);
  });
  page.on("pageerror", (error) => pageErrors.push(`${page.url()} ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });

  try {
    await test.step("登录页与表单样式", async () => {
      await page.goto("/login");
      const phone = page.getByLabel("手机号", { exact: true });
      const code = page.getByLabel("验证码", { exact: true });
      const submit = page.getByRole("button", { name: "进入山海同栖", exact: true });
      const zhihu = page.getByRole("button", { name: /知乎资料/ });

      for (const control of [phone, code, submit, zhihu]) {
        await expect.soft(control).toBeVisible();
        await expect.soft(control).toBeInViewport({ ratio: 1 });
      }
      for (const wrap of await page.locator(".login-v2-input-wrap").all()) {
        await expect.soft(wrap).toHaveCSS("border-radius", "14px");
      }
      await expect.soft(submit).toHaveClass(/\blogin-v2-submit\b/);
      await expect.soft(zhihu).toHaveClass(/\blogin-v2-zhihu\b/);
      await auditPage(page, "/login", "01-login.png");
    });

    await test.step("演示账号登录并巡检助手页", async () => {
      await loginDemoViaForm(page, "A", { goto: false });
      await page.goto("/mobile/publish");
      await auditPage(page, "/assistant", "02-assistant.png");
    });

    for (const [route, screenshot] of [
      ["/pets", "03-pets.png"],
      ["/orders", "04-orders.png"],
      ["/me", "05-me.png"],
    ]) {
      await test.step(`巡检 ${route}`, async () => {
        const response = await page.goto(route);
        expect(response?.ok(), `${route} 的页面响应`).toBe(true);
        await auditPage(page, route, screenshot);
      });
    }
  } finally {
    expect.soft(consoleErrors, "全流程 console.error").toEqual([]);
    expect.soft(pageErrors, "全流程 pageerror").toEqual([]);
    expect.soft(serverErrors, "全流程 HTTP 5xx 响应").toEqual([]);
  }
});
