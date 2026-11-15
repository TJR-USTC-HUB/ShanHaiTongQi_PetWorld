import { test, expect } from "@playwright/test";

/** 宠托师资料页：取得出发点后要看得出定位是否成功——显示坐标与精度、所在地区，并把地区补进“服务区域”。 */
test("宠托师填资料：使用演示出发点后，显示定位结果并把所在地区补进服务区域", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`138${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    await page.goto("/pet-world.html");
    await page.evaluate(async () => { await (window as unknown as { toggleRole: () => Promise<void> }).toggleRole(); });
    const districts = page.locator("#sitter-districts");
    await expect(districts).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#sitter-origin option")).toContainText("请先获取定位");
    // 原来填的是别的区：定位到海淀区后，海淀区被补进去，原来的保留
    await districts.fill("朝阳区");
    await page.getByTestId("demo-origin").click();
    await expect(page.getByTestId("origin-result")).toContainText("定位成功：北京市 海淀区附近");
    await expect(page.getByTestId("origin-result")).toContainText("已把“海淀区”加入上面的服务区域");
    await expect(districts).toHaveValue("海淀区、朝阳区");
    await expect(page.locator("#sitter-origin option")).toContainText("北纬 39.9830°，东经 116.3070°");
  } finally {
    await context.close();
  }
});
