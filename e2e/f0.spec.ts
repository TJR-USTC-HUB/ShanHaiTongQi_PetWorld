import { test, expect } from "@playwright/test";

for (const demoKey of ["A", "B"]) {
  test(`${demoKey} 登录后进入统一对话并看到主人导航`, async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("button", { name: `进入 ${demoKey}`, exact: true }).click();
    await expect(page).toHaveURL(/\/assistant$/);
    const petResponse = await page.request.post("/api/pets", { data: { name: `F0-${demoKey}-${Date.now()}`, species: "猫" } });
    expect(petResponse.ok()).toBeTruthy();
    await page.goto("/pets");
    await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("对话");
    await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("毛孩子");
    await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("喂养日历");
    await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("我的");
  });
}
