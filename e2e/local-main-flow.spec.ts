import { test, expect, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

async function newOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`139${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
}

test("真实界面完成建档、补充资料、后端报价和同版本双方确认", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const providerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const provider = await providerContext.newPage();
  try {
    await newOwner(owner);
    await owner.goto("/assistant");
    const composer = owner.locator("#chat-input");
    await composer.fill("我有两只猫：小雪是白色猫，怕生，每次吃40克猫粮；小墨是黑色猫，亲人。");
    await owner.getByRole("button", { name: "发送", exact: true }).click();
    const triggers = owner.getByTestId("pet-draft-trigger");
    await expect(triggers).toHaveCount(2, { timeout: 60_000 });
    const draftDialog = owner.getByRole("dialog", { name: "宠物档案草稿详情" });
    await triggers.first().click();
    await draftDialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
    await expect(triggers).toHaveCount(1, { timeout: 30_000 });
    await triggers.first().click();
    await draftDialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
    await expect(triggers).toHaveCount(0, { timeout: 30_000 });

    await composer.fill("给小雪安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算80元。");
    await owner.getByRole("button", { name: "发送", exact: true }).click();
    const proposal = owner.locator("section.scrap-card").filter({ has: owner.getByRole("heading", { name: "照护方案 · 需求草稿", exact: true }) });
    await expect(proposal).toContainText("待补充：服务地址", { timeout: 30_000 });
    await owner.getByTestId("mini-address-pill").click();
    await owner.getByRole("dialog", { name: "本次服务地址" }).getByRole("link", { name: /管理常用地址/ }).click();
    await expect(owner).toHaveURL(/\/addresses\?conversationId=/);
    const addressDetail = `测试路 ${Date.now().toString(36)} 室`;
    await owner.getByLabel("门牌号 / 详细地址").fill(addressDetail);
    await owner.getByRole("button", { name: "保存并用于本次照护", exact: true }).click();
    await expect(owner).toHaveURL(/\/mobile\/publish\?.*conversationId=/, { timeout: 20_000 });
    const conversationId = new URL(owner.url()).searchParams.get("conversationId");
    expect(conversationId).toBeTruthy();
    await owner.getByRole("button", { name: "确认需求并建单", exact: true }).click();
    await expect(owner.getByRole("heading", { name: "一页小小的约定" })).toBeVisible({ timeout: 30_000 });
    const conversationState = await owner.request.get(`/api/conversations/${conversationId}`);
    expect(conversationState.ok()).toBe(true);
    const createdOrderId = (await conversationState.json()).data.conversation.orderId as string;
    expect(createdOrderId).toBeTruthy();

    await expect(owner.getByRole("heading", { name: "补充本次照护资料" })).toBeVisible({ timeout: 30_000 });
    await owner.locator('select[name="vaccinationStatus"]').selectOption("已接种，日期待核对");
    await owner.locator('select[name="waterType"]').selectOption("常温饮用水");
    await owner.locator('input[name="foodBrand"]').fill("示例成猫粮");
    await owner.locator('textarea[name="suppliesLocation"]').fill("客厅指定收纳柜");
    await owner.locator('textarea[name="emergencyPlan"]').fill("异常立即联系主人；主人失联时联系平台人工，按双方已确认授权处理");
    await owner.locator('select[name="cancellationTerms"]').selectOption({ index: 1 });
    await owner.getByRole("button", { name: "保存资料并生成新方案", exact: true }).click();
    await expect(owner.getByTestId("details-note")).toBeVisible({ timeout: 30_000 });

    const merchantCard = owner.locator("#owner-sitters .sitter-card").filter({ hasText: "山野照护示例店" });
    await expect(merchantCard).toHaveCount(1, { timeout: 30_000 });
    const selectionResponse = owner.waitForResponse((response) => response.request().method() === "POST" && /\/api\/orders\/[^/]+\/select-provider$/.test(new URL(response.url()).pathname));
    await merchantCard.getByRole("button", { name: "选择", exact: true }).click();
    const selected = await selectionResponse;
    expect(selected.ok()).toBeTruthy();
    const orderId = (await selected.json()).data.order.id as string;
    const orderPath = `/orders/${encodeURIComponent(orderId)}`;
    await expect(owner.locator("#main-content")).toContainText("主人预算：¥80.00");
    await expect(owner.locator("#main-content")).toContainText(/服务方报价：¥\d/);
    const ownerConfirm = owner.getByRole("button", { name: "确认报价与照护方案", exact: true });
    await expect(ownerConfirm).toBeDisabled();
    await owner.getByLabel("我确认上述后端报价", { exact: true }).check();
    await expect(ownerConfirm).toBeDisabled();
    await owner.getByLabel("我同意上述取消条款", { exact: true }).check();
    await expect(ownerConfirm).toBeEnabled();
    await ownerConfirm.click();
    await expect(owner.getByTestId("owner-order-progress")).toBeVisible({ timeout: 30_000 });
    await expect(owner.locator("#main-content")).toContainText(/等待服务方接单|待接单/);

    await loginDemoViaForm(provider, "C");
    await expect(provider).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
    await provider.goto(`/sitter/orders/${encodeURIComponent(orderId)}`);
    await expect(provider.locator("#main-content")).toContainText(/不强行抱起/, { timeout: 30_000 });
    await provider.locator("#sitter-quote-consent").check();
    await provider.locator("#sitter-terms-consent").check();
    await provider.locator("#sitter-accept-button").click();
    await expect(provider.getByRole("heading", { name: /任务线/ })).toBeVisible({ timeout: 30_000 });

    await owner.goto(orderPath);
    await expect(owner.getByTestId("owner-order-progress")).toBeVisible({ timeout: 30_000 });
    await expect(owner.locator("#main-content")).toContainText(/双方已确认|已接单/);
    const result = await owner.request.get(`/api${orderPath}`);
    expect(result.ok()).toBeTruthy();
    const order = (await result.json()).data.order;
    expect(order.status).toBe("CONFIRMED");
    expect(order.contractReview.ownerConfirmed).toBe(true);
    expect(order.contractReview.providerConfirmed).toBe(true);
    expect(order.visitsV13).toHaveLength(1);
    expect(order.visitsV13[0].tasks).toHaveLength(6);
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await owner.screenshot({ path: testInfo.outputPath("owner-confirmed.png") });
    await provider.screenshot({ path: testInfo.outputPath("provider-tasks.png") });
  } finally {
    await ownerContext.close();
    await providerContext.close();
  }
});
