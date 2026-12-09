import { test, expect } from "@playwright/test";

/** 演示提示词：一句话带齐宠物名字、特征、时间、时长、预算、区域，只剩“服务地点”要选；点确认都有反馈。 */
const PROMPT = "帮我上门喂猫，我有两只小猫：一只叫奶牛的奶牛猫，一只叫年糕的中华田园猫。性格 怕生、慢热 饮食 定时喂食、多喝水 偏好 熟悉环境后更放松 注意 肠胃敏感。明天下午2点开始，服务1小时，预算100元，在海淀区。";

test("演示提示词：名字识别对、特征按标签拆开、不追问禁忌，点确认有提示", async ({ browser }) => {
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
    await page.locator("#chat-input").fill(PROMPT);
    await page.getByRole("button", { name: "发送" }).click();
    const cards = page.getByTestId("pet-draft-trigger");
    await expect(cards).toHaveCount(2, { timeout: 60_000 });
    // 名字只取“的”之前：奶牛、年糕（不是“奶牛的奶牛猫”）
    await expect(cards.nth(0)).toContainText("奶牛"); await expect(cards.nth(1)).toContainText("年糕");
    await expect(cards.nth(0)).not.toContainText("奶牛的奶牛猫"); await expect(cards.nth(1)).not.toContainText("中华田园猫性格");
    const dialog = page.getByRole("dialog", { name: "宠物档案草稿详情" });
    for (const index of [0, 1]) {
      await cards.nth(index).click();
      await expect(dialog).toContainText("怕生、慢热");
      await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    }
    // 已说明饮食和注意事项：不追问禁忌；唯一的追问是服务地点
    await expect(page.locator("#main-content")).toContainText("服务地点");
    await expect(page.locator("#main-content")).not.toContainText("有哪些饮食或照护禁忌");
    const request = page.locator("section.scrap-card").filter({ hasText: "需求草稿" });
    await expect(request).toContainText("上门喂养照护"); await expect(request).not.toContainText("PET_HOME_VISIT");
    // 点确认有反馈：弹提示
    await cards.first().click();
    await dialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
    await expect(page.getByText("宠物档案已保存")).toBeVisible({ timeout: 30_000 });
  } finally {
    await context.close();
  }
});
