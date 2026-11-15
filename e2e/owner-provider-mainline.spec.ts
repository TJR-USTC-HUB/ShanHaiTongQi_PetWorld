import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

const point = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };

async function loginDemo(page: Page, key: "A" | "C") {
  await page.request.post("/api/auth/demo", { data: { demoKey: key } });
}

async function assertNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function submitVisibleTask(item: Locator) {
  await item.locator(".task-line-toggle").click();
  const captureButtons = item.getByRole("button", { name: "打开站内相机" });
  const captureCount = await captureButtons.count();
  for (let index = 0; index < captureCount; index += 1) {
    await captureButtons.nth(index).click();
    await expect(item.getByRole("button", { name: "拍下当前画面" })).toBeVisible({ timeout: 10_000 });
    await item.getByRole("button", { name: "拍下当前画面" }).click();
    await expect(item.locator(".evidence-preview").nth(index)).toBeVisible({ timeout: 15_000 });
  }
  const amount = item.locator('input[name="amountG"]');
  if (await amount.count()) await amount.fill("40");
  const observation = item.locator('textarea[name="observation"]');
  if (await observation.count()) await observation.fill("状态平稳，已按协议完成照护。");
  for (const answer of await item.locator('input[name^="question:"]').all()) await answer.fill("页面链路猫");
  const submit = item.getByRole("button", { name: "提交任务数据" });
  if (await submit.count()) await submit.click();
}

test("主人和宠托师通过页面点击完成撮合单主线", async ({ browser }) => {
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

    await owner.goto(`/assistant?conversationId=${conversation.conversationId}`);
    await expect(owner).toHaveURL(new RegExp(`/assistant\\?conversationId=${conversation.conversationId}`));
    await owner.locator('textarea[placeholder="说说宠物和这次照护需求"]').fill(`请为${pet.name}安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算80元。`);
    await owner.getByRole("button", { name: "发送" }).click();
    const draft = owner.locator("section.ui-card").filter({ has: owner.getByRole("heading", { name: "照护方案", exact: true }) });
    await expect(draft).toBeVisible({ timeout: 15_000 });
    await expect(draft).toContainText("待补充：服务地点");
    const address = await owner.request.post("/api/addresses", { data: { label: "家", district: "海淀区", detail: "测试路一号楼 101 室", isDefault: true } });
    expect(address.ok(), await address.text()).toBeTruthy();
    await draft.getByRole("link", { name: /选择或更换服务地址/ }).click();
    await owner.getByRole("button", { name: "使用此地址" }).click();
    await expect(owner).toHaveURL(new RegExp(`/assistant\\?conversationId=${conversation.conversationId}`));
    await owner.locator("section.ui-card").filter({ has: owner.getByRole("heading", { name: "照护方案", exact: true }) }).getByRole("button", { name: "确认需求并建单" }).click();
    await expect(owner.getByRole("heading", { name: /照护方案 v\d+/ })).toBeVisible({ timeout: 30_000 });
    const conversationState = await owner.request.get(`/api/conversations/${conversation.conversationId}`);
    expect(conversationState.ok(), await conversationState.text()).toBeTruthy();
    const orderId = ((await conversationState.json()).data.conversation as { orderId?: string }).orderId;
    expect(orderId).toBeTruthy();

    await owner.getByLabel("疫苗情况").fill("主人已提供疫苗记录，接单时核对");
    await owner.getByLabel("饮水类型").fill("常温饮用水");
    await owner.getByLabel("用品位置").fill("客厅指定收纳柜");
    await owner.getByLabel("应急方案").fill("异常时联系主人；失联则转平台人工处理");
    await owner.getByLabel("取消条款提案").fill("服务开始前可申请取消，退款安排由双方确认");
    await owner.getByLabel("食物品牌（可选）").fill("示例成猫粮");
    await owner.getByLabel("服务类型", { exact: true }).selectOption("CAT_HOME_VISIT");
    await owner.getByLabel("服务开始时间").fill("2030-01-02T09:00");
    await owner.getByLabel("服务结束时间").fill("2030-01-02T10:00");
    await owner.getByLabel("服务时长（分钟）").fill("60");
    await owner.getByLabel("服务区域").selectOption("海淀区");
    await owner.getByLabel("预算（元）").fill("80");
    await owner.getByRole("button", { name: "保存资料并生成方案" }).click();
    await expect(owner.getByRole("button", { name: "选择候选服务方" })).toBeVisible({ timeout: 30_000 });
    await owner.getByRole("button", { name: "选择候选服务方" }).click();
    const candidate = owner.locator(".provider-candidate").filter({ hasText: "山野照护示例店" });
    await expect(candidate).toBeVisible();
    await candidate.locator('input[type="radio"]').check();
    await owner.getByRole("button", { name: "选择此服务方" }).click();
    // Selection refreshes the proposal and resets both acknowledgements.
    // Wait for the selected provider and quote to appear before consenting.
    await expect(owner.getByRole("button", { name: "更换候选服务方" })).toBeVisible();
    await expect(owner.getByText(/服务方报价：¥\d/)).toBeVisible();
    const quoteConsent = owner.getByLabel("我确认上述报价");
    const termsConsent = owner.getByLabel("我同意上述取消条款");
    await quoteConsent.check();
    await expect(quoteConsent).toBeChecked();
    await termsConsent.check();
    await expect(termsConsent).toBeChecked();
    const confirmProposal = owner.getByRole("button", { name: "确认报价与照护方案" });
    await expect(confirmProposal).toBeEnabled();
    await confirmProposal.click();
    await expect(owner.getByText("等待服务方确认").first()).toBeVisible({ timeout: 30_000 });

    await sitter.goto("/login");
    await loginDemo(sitter, "C");
    await sitter.goto(`/sitter/orders/${orderId}`);
    await expect(sitter.getByRole("button", { name: "确认条款并接单" })).toBeVisible({ timeout: 15_000 });
    await sitter.getByLabel("我确认上述报价").check();
    await sitter.getByLabel("我同意上述取消条款").check();
    await sitter.getByRole("button", { name: "确认条款并接单" }).click();
    await expect(sitter.getByRole("button", { name: "我出发了" })).toBeVisible({ timeout: 15_000 });
    await sitter.getByRole("button", { name: "我出发了" }).click();
    await expect(sitter.getByRole("button", { name: "到达签到" })).toBeVisible({ timeout: 15_000 });
    await sitter.getByRole("button", { name: "到达签到" }).click();
    await expect(sitter.getByText("签到：定位显示在约定区域附近")).toBeVisible({ timeout: 15_000 });
    const taskItems = sitter.locator(".task-line-item");
    const taskCount = await taskItems.count();
    expect(taskCount).toBeGreaterThan(0);
    for (let index = 0; index < taskCount; index += 1) await submitVisibleTask(taskItems.nth(index));
    await expect(sitter.getByRole("button", { name: "我已离开并签退" })).toBeEnabled({ timeout: 20_000 });
    await sitter.getByRole("button", { name: "我已离开并签退" }).click();
    await expect(sitter.getByText("已保存").last()).toBeVisible({ timeout: 20_000 });

    await owner.goto(`/orders/${orderId}`);
    await expect(owner.getByRole("heading", { name: /服务报告 v\d+/ })).toBeVisible({ timeout: 60_000 });
    await expect(owner.getByText("任务与证据")).toBeVisible();
    await owner.getByRole("button", { name: "确认验收" }).click();
    await expect(owner.getByTestId("order-report-details").locator(".section-heading .tag")).toHaveText("已验收", { timeout: 15_000 });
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
