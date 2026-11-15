import { test, expect } from "@playwright/test";

/** 名字不是必填项：没取名也能确认宠物卡，自动按“毛色+种类”称呼，重名加序号。 */
test("宠物没取名也能确认，自动命名", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`137${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.locator("#chat-input").fill("我有一只狗，黑色的，怕生。");
    await page.getByRole("button", { name: "发送" }).click();
    const card = page.locator("section.scrap-card").filter({ hasText: "宠物档案草稿" });
    await expect(card).toHaveCount(1, { timeout: 60_000 });
    await expect(card).not.toContainText("还缺：名字");
    const confirm = card.getByRole("button", { name: "确认这只宠物" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.locator("section.scrap-card").filter({ hasText: "宠物档案草稿" })).toHaveCount(0, { timeout: 30_000 });
    const pets = (await (await page.request.get("/api/pets")).json()).data.pets as Array<{ name: string; species: string }>;
    expect(pets).toHaveLength(1);
    expect(pets[0].species).toBe("狗");
    // 抽到毛色就叫“黑色狗”，没抽到就叫“狗宝宝”（规则模式下可能没抽到毛色）
    expect(["黑色狗", "狗宝宝"]).toContain(pets[0].name);
  } finally {
    await context.close();
  }
});
