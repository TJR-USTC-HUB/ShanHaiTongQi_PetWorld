import { expect, test } from "@playwright/test";

/** 手机用 http://局域网IP 打开演示时不是安全上下文：没有 crypto.randomUUID、相机、定位。手机端页面必须照样能用。 */
test("非安全上下文（手机扫码访问）下手机端仍可登录、发消息", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    // 模拟非安全上下文：浏览器在 http://非localhost 下就是这样
    delete (Crypto.prototype as unknown as Record<string, unknown>).randomUUID;
    Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "geolocation", { value: undefined, configurable: true });
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
  });

  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`136${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(\?|$)/);
  await page.goto("/pet-world.html");

  const uuid = await page.evaluate(() => (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "missing"));
  expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  await page.getByRole("button", { name: "发个需求" }).first().click();
  await expect(page.locator("#main-content")).toContainText("跟小栖说一声");
  await page.locator("#chat-input").fill("帮我喂狗");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator("#chat-thread")).toContainText("帮我喂狗");
  await expect(page.locator("#chat-thread")).toContainText("禁忌", { timeout: 60_000 });
  // 定位：非安全上下文要明确说是地址不是 HTTPS 的问题，而不是让人去“开权限”
  await page.getByTestId("mini-address-pill").click();
  const dialog = page.getByRole("dialog", { name: "本次服务地址" });
  await dialog.getByRole("button", { name: "使用当前位置" }).click();
  await expect(dialog).toContainText("浏览器不允许定位");
  await expect(dialog).toContainText("Insecure origins treated as secure");
  expect(errors).toEqual([]);
});
