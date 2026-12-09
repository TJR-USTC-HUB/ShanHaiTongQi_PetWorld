import { test, expect } from "@playwright/test";
import { json } from "./support/mobile-order";

/** 主人在协议页走完确认：补资料 → 选服务方 → 勾两项 → “确认报价与照护方案”。订单从待确认变成“双方确认中/等待服务方接单”。 */
test("主人在界面上确认协议（不走接口）：选服务方、勾选、点确认", async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`139${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    const pet = (await json<{ pet: { id: string } }>(await page.request.post("/api/pets", { data: { name: `确认狗${Date.now()}`, species: "狗", profile: { personality: "亲人" } } }), "建档")).pet;
    const cid = (await json<{ conversation: { conversationId: string } }>(await page.request.post("/api/conversations", { data: {} }), "会话")).conversation.conversationId;
    await json(await page.request.post(`/api/conversations/${cid}/messages`, { data: { messageId: `c-${Date.now()}`, message: "请帮我喂狗，明天上午9点到10点，在海淀区，预算80元" } }), "发需求");
    const orderId = (await json<{ order: { id: string } }>(await page.request.post("/api/orders/from-conversation", { data: { conversationId: cid, petId: pet.id } }), "建单")).order.id;

    await page.goto("/pet-world.html");
    await page.evaluate(() => (window as unknown as { navigateTo: (name: string) => void }).navigateTo("agreement"));
    const main = page.locator("#main-content");
    await expect(main).toContainText("一页小小的约定", { timeout: 30_000 });
    // 顶部四步进度：一开始在第 1 步“补资料”
    await expect(page.getByTestId("steps-banner")).toHaveAttribute("data-step", "1");
    // 1. 补资料（用点选 + 下拉）
    await page.getByTestId("chips-emergencyPlan").getByRole("button").first().click();
    await page.getByTestId("chips-suppliesLocation").getByRole("button").first().click();
    await page.locator('#owner-details-form select[name="vaccinationStatus"]').selectOption({ index: 1 });
    await page.locator('#owner-details-form select[name="waterType"]').selectOption({ index: 1 });
    await page.locator('#owner-details-form select[name="cancellationTerms"]').selectOption({ index: 1 });
    await page.getByRole("button", { name: "保存资料并生成新方案" }).click();
    // 2. 选服务方
    await expect(main).toContainText("可接单服务方", { timeout: 60_000 });
    await main.getByRole("button", { name: "选择", exact: true }).first().click();
    await expect(main.getByRole("button", { name: "已选", exact: true })).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId("steps-banner")).toHaveAttribute("data-step", "3");
    // 3. 勾选 + 确认
    await main.getByLabel("我确认上述后端报价").check();
    await main.getByLabel("我同意上述取消条款").check();
    const confirm = main.getByRole("button", { name: "确认报价与照护方案" });
    await expect(confirm).toBeEnabled({ timeout: 30_000 });
    await confirm.click();
    await expect.poll(async () => (await json<{ order: { contractReview: { ownerConfirmed: boolean } } }>(await page.request.get(`/api/orders/${orderId}`), "读订单")).order.contractReview.ownerConfirmed, { timeout: 60_000 }).toBe(true);
    // 主人确认后：页面进入纵向进度页，提示“等待服务方接单”
    await expect(page.locator('[data-testid="owner-order-progress"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#main-content")).toContainText(/等待服务方接单|主人已确认/);
  } finally {
    await context.close();
  }
});
