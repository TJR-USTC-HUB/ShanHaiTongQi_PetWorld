import { expect, test } from "@playwright/test";

test("正式手机端沿用线稿并持久切换主人和宠托师", async ({ page }) => {
  const login = await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  expect(login.ok()).toBe(true);

  await page.goto("/");
  await expect(page).toHaveURL(/\/pet-world\.html$/);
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
