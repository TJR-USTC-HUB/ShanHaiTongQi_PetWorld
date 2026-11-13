import { test, expect } from "@playwright/test";

test("演示登录、建档后能看到五个主导航标签", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "进入 C" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByLabel("它的名字").fill(`测试宠物-${Date.now()}`);
  await page.getByLabel("它是什么动物").fill("猫");
  await page.getByRole("button", { name: "完成建档" }).click();
  await expect(page).toHaveURL(/\/pet\//);
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav.getByText("世界")).toBeVisible();
  await expect(nav.getByText("养护")).toBeVisible();
  await expect(nav.getByText("服务")).toBeVisible();
  await expect(nav.getByText("宠友")).toBeVisible();
  await expect(nav.getByText("我的")).toBeVisible();
});
