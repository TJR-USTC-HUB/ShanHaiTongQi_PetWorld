import { test, expect } from "@playwright/test";

/** 手机网络不稳：流只收到一半（没有最终结果）时，页面要去读服务器已保存的结果，而不是一直报“消息没有送达”。 */
test("对话流中途断开：自动读取服务器已保存的回复", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`135${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    await page.route("**/messages/stream", async (route) => {
      const real = await route.fetch();           // 服务器照常处理并保存结果
      const first = (await real.text()).split("\n\n")[0] + "\n\n";   // 手机只收到第一条进度，后面的断了
      await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: first });
    });
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.locator("#chat-input").fill("我有一只猫，叫奶糖，白色，怕生");
    await page.getByRole("button", { name: "发送" }).click();
    await expect(page.locator("#chat-thread")).toContainText("奶糖", { timeout: 60_000 });
    // 恢复成功：出现宠物档案草稿入口，没有“尚未送达”的重试提示，也没有错误卡
    await expect(page.getByTestId("pet-draft-trigger")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId("pet-draft-trigger")).toContainText("奶糖");
    await expect(page.getByText("上一条消息尚未送达")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
