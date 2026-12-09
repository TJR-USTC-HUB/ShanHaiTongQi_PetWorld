import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

const point = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };

async function loginDemo(page: Page, key: "A" | "C") {
  await page.request.post("/api/auth/demo", { data: { demoKey: key } });
}

async function assertNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function submitTaskDialog(page: Page, taskButton: Locator) {
  await taskButton.click();
  const dialog = page.locator("#sitter-task-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  const captureButtons = dialog.getByRole("button", { name: /打开水印相机/ });
  const captureCount = await captureButtons.count();
  for (let index = 0; index < captureCount; index += 1) {
    await captureButtons.nth(index).click();
    await expect(dialog.getByRole("button", { name: /拍下当前画面/ })).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole("button", { name: /拍下当前画面/ }).click();
    await expect(dialog.getByTestId("withdraw-evidence").nth(index)).toBeVisible({ timeout: 20_000 });
  }
  const amount = dialog.locator('input[id^="sitter-amount-"]');
  if (await amount.count()) await amount.fill("40");
  const observation = dialog.locator('textarea[id^="sitter-observation-"]');
  if (await observation.count()) await observation.fill("状态平稳，已按协议完成照护。");
  for (const answer of await dialog.locator("input[data-sitter-question]").all()) await answer.fill("页面链路猫");
  const submit = dialog.getByRole("button", { name: "提交任务记录", exact: true });
  if (await submit.count()) {
    await submit.click();
    await expect(dialog.getByRole("button", { name: "已提交", exact: true })).toBeVisible({ timeout: 30_000 });
  }
  await dialog.getByRole("button", { name: "关闭任务详情" }).click();
  await expect(dialog).toBeHidden();
}

test("主人和宠托师通过页面点击完成撮合单主线", async ({ browser }) => {
  test.setTimeout(180_000);
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, geolocation: point, permissions: ["geolocation", "camera"] });
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 }, geolocation: point, permissions: ["geolocation", "camera"] });
  const owner = await ownerContext.newPage();
  const sitter = await sitterContext.newPage();
  try {
    await owner.goto("/login");
    const ownerLogin = await owner.request.post("/api/auth/login", { data: { phone: `139${String(Date.now()).slice(-8)}`, code: "246810" } });
    expect(ownerLogin.ok()).toBeTruthy();
    const pet = (await (await owner.request.post("/api/pets", { data: { name: "页面链路猫", species: "猫", profile: { personality: "怕生", feeding: { amountG: 40 }, careNotes: "保持安静" } } })).json()).data.pet as { id: string; name: string };
    const conversation = (await (await owner.request.post("/api/conversations", { data: { fresh: true } })).json()).data.conversation as { conversationId: string };

    await owner.goto(`/mobile/publish?conversationId=${conversation.conversationId}`);
    expect(new URL(owner.url()).searchParams.get("conversationId")).toBe(conversation.conversationId);
    await owner.locator('#chat-input').fill(`请为${pet.name}安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算80元。`);
    await owner.getByRole("button", { name: "发送" }).click();
    const draft = owner.locator("section.scrap-card").filter({ has: owner.getByRole("heading", { name: "照护方案 · 需求草稿", exact: true }) });
    await expect(draft).toBeVisible({ timeout: 30_000 });
    await expect(draft).toContainText("待补充：服务地址");
    const address = await owner.request.post("/api/addresses", { data: { label: "家", district: "海淀区", detail: "测试路一号楼 101 室", isDefault: true } });
    expect(address.ok(), await address.text()).toBeTruthy();
    await owner.getByTestId("mini-address-pill").click();
    await owner.getByRole("dialog", { name: "本次服务地址" }).getByRole("link", { name: /管理常用地址/ }).click();
    await owner.getByRole("button", { name: "选用", exact: true }).click();
    await expect(owner).toHaveURL(/\/mobile\/publish\?.*conversationId=/, { timeout: 20_000 });
    expect(new URL(owner.url()).searchParams.get("conversationId")).toBe(conversation.conversationId);
    await owner.getByTestId("create-order").click();
    await expect(owner.getByRole("heading", { name: "一页小小的约定" })).toBeVisible({ timeout: 30_000 });
    const conversationState = await owner.request.get(`/api/conversations/${conversation.conversationId}`);
    expect(conversationState.ok(), await conversationState.text()).toBeTruthy();
    const orderId = ((await conversationState.json()).data.conversation as { orderId?: string }).orderId;
    expect(orderId).toBeTruthy();

    await owner.locator('select[name="vaccinationStatus"]').selectOption("已接种，日期待核对");
    await owner.locator('select[name="waterType"]').selectOption("常温饮用水");
    await owner.locator('input[name="foodBrand"]').fill("示例成猫粮");
    await owner.locator('textarea[name="suppliesLocation"]').fill("客厅指定收纳柜");
    await owner.locator('textarea[name="emergencyPlan"]').fill("异常时联系主人；失联则转平台人工处理");
    await owner.locator('select[name="cancellationTerms"]').selectOption({ index: 1 });
    await owner.getByRole("button", { name: "保存资料并生成新方案" }).click();
    await expect(owner.getByTestId("details-note")).toBeVisible({ timeout: 30_000 });

    const candidate = owner.locator("#owner-sitters .sitter-card").filter({ hasText: "山野照护示例店" });
    await expect(candidate).toBeVisible({ timeout: 30_000 });
    await candidate.getByRole("button", { name: "选择", exact: true }).click();
    await expect(owner.locator("#main-content")).toContainText(/服务方报价：¥\d/, { timeout: 20_000 });
    const quoteConsent = owner.getByLabel("我确认上述后端报价");
    const termsConsent = owner.getByLabel("我同意上述取消条款");
    await quoteConsent.check();
    await expect(quoteConsent).toBeChecked();
    await termsConsent.check();
    await expect(termsConsent).toBeChecked();
    const confirmProposal = owner.getByRole("button", { name: "确认报价与照护方案" });
    await expect(confirmProposal).toBeEnabled();
    await confirmProposal.click();
    await expect(owner.getByTestId("owner-order-progress")).toBeVisible({ timeout: 30_000 });
    await expect(owner.locator("#main-content")).toContainText(/等待服务方接单|待接单/);

    await sitter.goto("/login");
    await loginDemo(sitter, "C");
    await sitter.goto(`/sitter/orders/${orderId}`);
    await expect(sitter.locator("#sitter-accept-button")).toBeVisible({ timeout: 20_000 });
    await sitter.locator("#sitter-quote-consent").check();
    await sitter.locator("#sitter-terms-consent").check();
    await sitter.locator("#sitter-accept-button").click();
    await expect(sitter.getByRole("button", { name: /我出发了（获取定位）/ })).toBeVisible({ timeout: 20_000 });
    await sitter.getByRole("button", { name: /我出发了（获取定位）/ }).click();
    await expect(sitter.getByRole("button", { name: /到达签到（获取定位）/ })).toBeVisible({ timeout: 20_000 });
    await sitter.getByRole("button", { name: /到达签到（获取定位）/ }).click();
    await expect(sitter.locator("#main-content")).toContainText("签到：定位显示在约定区域附近", { timeout: 20_000 });
    const taskButtons = sitter.locator("[data-task-open]");
    const taskCount = await taskButtons.count();
    expect(taskCount).toBeGreaterThan(0);
    for (let index = 0; index < taskCount; index += 1) await submitTaskDialog(sitter, taskButtons.nth(index));
    const checkoutButton = sitter.getByRole("button", { name: "提交离开定位并生成报告草案", exact: true });
    await expect(checkoutButton).toBeEnabled({ timeout: 20_000 });
    await checkoutButton.click();
    await expect(sitter.locator("#main-content")).toContainText("服务报告", { timeout: 30_000 });

    await owner.goto(`/orders/${orderId}`);
    await expect(owner.getByTestId("owner-order-progress")).toBeVisible({ timeout: 30_000 });
    await owner.getByRole("button", { name: "查看报告并验收" }).click();
    await expect(owner.getByRole("heading", { name: "本单存档报告" })).toBeVisible({ timeout: 30_000 });
    await expect(owner.locator("#main-content")).toContainText("今天做了这些事");
    // 浏览器自动化连续拍摄前/后图间隔 < 20 秒会触发真实核验工单，主人须逐项人工确认通过后才能整单验收
    const confirmTaskButtons = owner.getByTestId("owner-confirm-task");
    while ((await confirmTaskButtons.count()) > 0) {
      const before = await confirmTaskButtons.count();
      await confirmTaskButtons.first().click();
      await expect(confirmTaskButtons).toHaveCount(before - 1, { timeout: 20_000 });
    }
    const acceptButton = owner.getByRole("button", { name: "确认验收这一单", exact: true });
    await expect(acceptButton).toBeEnabled({ timeout: 20_000 });
    await acceptButton.click();
    await expect(owner.locator("#main-content")).toContainText("已验收", { timeout: 20_000 });
    await assertNoHorizontalOverflow(owner);
    await assertNoHorizontalOverflow(sitter);
  } finally {
    await closeContext(ownerContext);
    await closeContext(sitterContext);
  }
});

async function closeContext(context: BrowserContext) {
  await context.close();
}
