import { test, expect } from "@playwright/test";

for (const demoKey of ["A", "B"]) {
  test(`${demoKey} 登录、建档、刷新后能看到主人端导航标签`, async ({ page }) => {
    const name = `测试${demoKey}-${Date.now()}`;
    await page.goto("/login");
    await page.getByRole("button", { name: `进入 ${demoKey}`, exact: true }).click();
    await expect(page).toHaveURL(/\/onboarding$/);
    await page.getByLabel("它的名字").fill(name);
    await page.getByLabel("它是什么动物").fill("猫");
    await page.getByRole("button", { name: "完成建档" }).click();
    await expect(page).toHaveURL(/\/pet\//);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "主导航" });
    await expect(nav.getByText("对话")).toBeVisible();
    await expect(nav.getByText("毛孩子")).toBeVisible();
    await expect(nav.getByText("喂养日历")).toBeVisible();
    await expect(nav.getByText("我的")).toBeVisible();
  });
}
