import { test, expect } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

for (const demoKey of ["A", "B"]) {
  test(`${demoKey} 登录后进入统一对话并看到主人导航`, async ({ page }) => {
    await loginDemoViaForm(page, demoKey as "A" | "B");
    await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
    const petResponse = await page.request.post("/api/pets", { data: { name: `F0-${demoKey}-${Date.now()}`, species: "猫" } });
    expect(petResponse.ok()).toBeTruthy();
    await page.goto("/pets");
    await expect(page).toHaveURL(/\/mobile\/archive$/);
    await expect(page.locator("#app-nav")).toContainText("首页");
    await expect(page.locator("#app-nav")).toContainText("服务");
    await expect(page.locator("#app-nav")).toContainText("档案");
    await expect(page.locator("#app-nav")).toContainText("我的");
    await expect(page.getByRole("heading", { name: "小鱼干存折" })).toBeVisible();
  });
}
