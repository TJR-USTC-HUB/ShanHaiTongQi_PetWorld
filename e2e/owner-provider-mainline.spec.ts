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
    await owner.locator('textarea[placeholder="说说宠物和这次照护需求"]').fill(`请为${pet.name}安排猫咪上门照护，2030-01-02 09:00到10:00，预算45元。`);
    await owner.getByRole("button", { name: "发送" }).click();
    await expect(owner.locator(".conversation-action-message").filter({ hasText: "我整理了这次照护需求" })).toBeVisible({ timeout: 15_000 });

    // The location choice is a visible card action; the browser sample is
    // reduced to a district before the conversation endpoint receives it.
    await owner.getByRole("button", { name: "使用浏览器定位" }).click();
    await expect(owner.getByTestId("conversation-location-picker")).toBeHidden({ timeout: 5_000 });
    await owner.locator(".conversation-action-message").filter({ hasText: "我整理了这次照护需求" }).last().getByRole("button", { name: "确认需求并生成规划" }).click();
    await expect(owner.getByRole("heading", { name: /照护方案 v1/ })).toBeVisible({ timeout: 15_000 });
    await owner.getByRole("button", { name: "满意，继续" }).click();
    await expect(owner.getByRole("link", { name: "查看候选服务方" })).toBeVisible({ timeout: 15_000 });
    await owner.getByRole("link", { name: "查看候选服务方" }).click();
    await expect(owner).toHaveURL(/\/service\?orderId=/);
    const orderId = new URL(owner.url()).searchParams.get("orderId");
    expect(orderId).toBeTruthy();

    await expect(owner.getByTestId("service-directory")).toBeVisible({ timeout: 15_000 });
    const candidate = owner.locator(".provider-candidate").filter({ hasText: "山野照护示例店" });
    await expect(candidate).toBeVisible();
    await candidate.locator('input[type="radio"]').check();
    await owner.getByRole("button", { name: "选择并等待确认" }).click();
    await expect(owner).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await expect(owner.getByText("等待宠托师确认")).toBeVisible();

    await sitter.goto("/login");
    await loginDemo(sitter, "C");
    await sitter.goto(`/sitter/orders/${orderId}`);
    await expect(sitter.getByRole("button", { name: "接受任务" })).toBeVisible({ timeout: 15_000 });
    await sitter.getByRole("button", { name: "接受任务" }).click();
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
    await expect(owner.getByText("已验收")).toBeVisible({ timeout: 15_000 });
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
