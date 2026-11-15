import { expect, type Page } from "@playwright/test";
import { DEMO_PHONES, type DemoAccountKey } from "../../src/lib/demo-accounts";

/** 演示账号也走手机号 + 验证码登录（登录页没有快捷按钮）。 */
export async function loginDemoViaForm(page: Page, key: DemoAccountKey, options: { goto?: boolean } = {}) {
  if (options.goto !== false) await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(DEMO_PHONES[key]);
  await page.getByLabel("验证码", { exact: true }).fill(process.env.DEV_OTP_CODE ?? "246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(\?|$)/);
}
