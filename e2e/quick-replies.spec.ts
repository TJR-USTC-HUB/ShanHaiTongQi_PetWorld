import { test, expect } from "@playwright/test";

/** 追问用点选：饮食禁忌、注意事项、时间……都是选项，“其他”给输入框，不用打字。 */
test("手机页追问给选项，点选即回答；其他可输入", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`131${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.locator("#chat-input").fill("我有一只猫，叫奶糖");
    await page.getByRole("button", { name: "发送" }).click();
    const quick = page.getByTestId("quick-replies");
    await expect(quick).toContainText("没有禁忌", { timeout: 60_000 });
    await expect(quick).toContainText("其他禁忌");
    await quick.getByRole("button", { name: "不能吃鸡肉" }).click();
    // 点选后下一问是注意事项，同样是选项
    await expect(page.getByTestId("quick-replies")).toContainText("没有特别注意", { timeout: 60_000 });
    await expect(page.locator("#chat-thread")).toContainText("不能吃鸡肉");
    // “其他”：出现输入框，输入后确定即发送
    await page.getByTestId("quick-replies").getByRole("button", { name: /其他注意事项/ }).click();
    await page.locator("#quick-other").fill("门要关好");
    await page.getByRole("button", { name: "确定" }).click();
    await expect(page.locator("#chat-thread")).toContainText("门要关好", { timeout: 60_000 });
    // 对话区先显示用户发送的文字；等服务器将本轮草稿保存后再核对。
    await expect.poll(async () => {
      const response = await page.request.get("/api/conversations");
      if (!response.ok()) return null;
      const drafts = (await response.json()).data.conversation.petDrafts as Array<{ fields: { taboos?: string; careNotes?: string } }>;
      return drafts[0]?.fields ?? null;
    }, { timeout: 20_000 }).toMatchObject({ taboos: "不能吃鸡肉", careNotes: "门要关好" });
  } finally {
    await context.close();
  }
});
