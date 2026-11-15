import { test, expect } from "@playwright/test";

test("新用户在对话中确认两张宠物卡后只写入两只宠物", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto("/login");
  const phone = `139${String(Date.now()).slice(-8)}`;
  await page.getByLabel("手机号").fill(phone);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  const created = await page.request.post("/api/conversations", { data: {} });
  expect(created.ok()).toBeTruthy();
  const conversation = (await created.json()).data.conversation as { conversationId: string };
  const message = await page.request.post(`/api/conversations/${conversation.conversationId}/messages`, { data: { messageId: `two-cats-${Date.now()}`, message: "我有两只猫：小雪是白色猫，怕生；小墨是黑色猫，亲人。" } });
  expect(message.ok()).toBeTruthy();
  const cards = ((await message.json()).data.response.cards as Array<{ kind: string; data: { draftId: string; revision: number; fields: { name?: string } } }>).filter((card) => card.kind === "PET_PROFILE_CONFIRM");
  expect(cards.map((card) => card.data.fields.name)).toEqual(["小雪", "小墨"]);
  for (const card of cards) {
    const confirmed = await page.request.post(`/api/conversations/${conversation.conversationId}/confirm-pet`, { data: { draftId: card.data.draftId, draftRevision: card.data.revision } });
    expect(confirmed.ok()).toBeTruthy();
  }
  const pets = await page.request.get("/api/pets");
  expect((await pets.json()).data.pets.filter((pet: { name: string }) => ["小雪", "小墨"].includes(pet.name))).toHaveLength(2);
  await context.close();
});

test("两个浏览器上下文完成平台单到 CONFIRMED 并生成上门任务", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const providerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const provider = await providerContext.newPage();
  await owner.goto("/login");
  await owner.getByLabel("手机号").fill(`136${String(Date.now()).slice(-8)}`);
  await owner.getByLabel("验证码").fill("246810");
  await owner.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(owner).toHaveURL(/\/assistant$/);
  const petResponse = await owner.request.post("/api/pets", { data: { name: `联调猫${Date.now()}`, species: "猫", profile: { personality: "温顺", diet: "每次30克猫粮" } } });
  expect(petResponse.ok()).toBeTruthy();
  const petBody = (await petResponse.json()).data.pet as { id: string; name: string };
  const petId = petBody.id;
  const conversationResponse = await owner.request.post("/api/conversations", { data: {} });
  const conversationId = (await conversationResponse.json()).data.conversation.conversationId as string;
  const messageResponse = await owner.request.post(`/api/conversations/${conversationId}/messages`, { data: { messageId: `request-${Date.now()}`, message: `给${petBody.name}安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算80元。` } });
  expect(messageResponse.ok()).toBeTruthy();
  const orderResponse = await owner.request.post("/api/orders/from-conversation", { data: { conversationId, petId } });
  expect(orderResponse.ok()).toBeTruthy();
  const orderId = (await orderResponse.json()).data.order.id as string;
  const draft = await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "draft" } });
  expect(draft.ok()).toBeTruthy();
  const contract = (await draft.json()).data.contract as { id: string };
  const approval = await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", contractId: contract.id } });
  expect(approval.ok()).toBeTruthy();
  const candidatesResponse = await owner.request.get(`/api/orders/${orderId}/candidates`);
  expect(candidatesResponse.ok()).toBeTruthy();
  const candidates = (await candidatesResponse.json()).data.candidates as Array<{ providerId: string }>;
  expect(candidates.length).toBeGreaterThan(0);
  const selected = await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidates[0].providerId } });
  expect(selected.ok()).toBeTruthy();
  await provider.goto("/login");
  await Promise.all([
    provider.waitForResponse((response) => response.url().endsWith("/api/auth/demo") && response.request().method() === "POST"),
    provider.getByRole("button", { name: "进入 C", exact: true }).click(),
  ]);
  await expect(provider).toHaveURL(/\/assistant$/);
  const accepted = await provider.request.post(`/api/orders/${orderId}/provider-accept`, { data: {} });
  expect(accepted.ok()).toBeTruthy();
  const acceptedBody = (await accepted.json()).data;
  expect(acceptedBody.order.status).toBe("CONFIRMED");
  expect(acceptedBody.visit.id).toBeTruthy();
  expect(acceptedBody.tasks.length).toBeGreaterThan(0);
  const final = await owner.request.get(`/api/orders/${orderId}`);
  expect((await final.json()).data.order.status).toBe("CONFIRMED");
  expect((await final.json()).data.order.pet.id).toBe(petId);
  await ownerContext.close();
  await providerContext.close();
});

test("商家自有单由宠主确认协议后由绑定商家接单", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const merchantContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const merchant = await merchantContext.newPage();
  await owner.goto("/login");
  await owner.getByRole("button", { name: "进入 A", exact: true }).click();
  await owner.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  await expect(owner).toHaveURL(/\/assistant$/);
  const ownerUser = (await (await owner.request.get("/api/auth/me")).json()).data.user as { id: string };
  const petResponse = await owner.request.post("/api/pets", { data: { name: `自有单猫${Date.now()}`, species: "猫", profile: { personality: "亲人" } } });
  expect(petResponse.ok()).toBeTruthy();
  const petId = ((await petResponse.json()).data.pet as { id: string }).id;

  await merchant.goto("/login");
  await merchant.getByRole("button", { name: "进入 C", exact: true }).click();
  await merchant.request.post("/api/auth/demo", { data: { demoKey: "C" } });
  await expect(merchant).toHaveURL(/\/assistant$/);
  const providersResponse = await merchant.request.get("/api/providers?type=business&serviceType=CAT_HOME_VISIT&district=海淀区&species=猫");
  expect(providersResponse.ok()).toBeTruthy();
  const provider = ((await providersResponse.json()).data.providers as Array<{ id: string; hasBookingAccount: boolean }>).find((item) => item.hasBookingAccount);
  expect(provider).toBeTruthy();
  const created = await merchant.request.post("/api/orders/merchant", { data: { ownerId: ownerUser.id, petId, providerId: provider!.id, district: "海淀区", requestRaw: "商家自有客户的猫咪上门照护" } });
  expect(created.ok()).toBeTruthy();
  const orderId = ((await created.json()).data.order as { id: string }).id;
  const draft = await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "draft" } });
  expect(draft.ok()).toBeTruthy();
  const contractId = ((await draft.json()).data.contract as { id: string }).id;
  const approval = await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", contractId } });
  expect(approval.ok()).toBeTruthy();
  const accepted = await merchant.request.post(`/api/orders/${orderId}/provider-accept`, { data: { quoteCents: 8000 } });
  expect(accepted.ok()).toBeTruthy();
  const body = (await accepted.json()).data as { order: { source: string; status: string; providerId: string }; visit: { id: string }; tasks: unknown[] };
  expect(body.order.source).toBe("MERCHANT_OWNED");
  expect(body.order.status).toBe("CONFIRMED");
  expect(body.order.providerId).toBe(provider!.id);
  expect(body.visit.id).toBeTruthy();
  expect(body.tasks.length).toBeGreaterThan(0);
  await ownerContext.close();
  await merchantContext.close();
});

test("主人与宠托师身份的导航和历史抽屉按当前身份过滤", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  await expect(page).toHaveURL(/\/assistant$/);
  await page.goto("/assistant");
  await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("对话");
  await page.getByRole("button", { name: "切换身份" }).click();
  await page.getByRole("button", { name: "宠托师" }).click();
  await expect(page).toHaveURL(/\/sitter\/tasks$/);
  await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("任务");
  await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("进行中");
  await page.getByRole("button", { name: "历史会话" }).click();
  await expect(page.getByRole("dialog", { name: "历史记录" })).toContainText(/已完成订单|还没有已完成订单/);
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "切换身份" }).click();
  await page.getByRole("button", { name: "主人" }).click();
  await expect(page.getByRole("navigation", { name: "主导航" })).toContainText("喂养日历");
});

test("对话编辑区固定在底部且没有外围卡片边界", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`135${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await page.goto("/assistant");
  const composer = page.locator(".conversation-composer");
  const bottomNav = page.locator(".bottom-nav");
  await expect(composer).toBeVisible();
  await expect(page.locator(".conversation-shell.ui-card")).toHaveCount(0);
  await expect(page.locator(".assistant-cat")).toBeHidden();
  const composerBox = await composer.boundingBox();
  const navBox = await bottomNav.boundingBox();
  expect(composerBox).toBeTruthy();
  expect(navBox).toBeTruthy();
  expect(Math.abs((composerBox?.y ?? 0) + (composerBox?.height ?? 0) - (navBox?.y ?? 0))).toBeLessThanOrEqual(1);
});

test("每次打开主人对话都会新建会话并进入历史列表", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`137${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await expect(page.locator("textarea[placeholder='说说宠物和这次照护需求']")).toBeVisible();

  const history = async () => {
    const response = await page.request.get("/api/me/history?mode=owner");
    expect(response.ok()).toBeTruthy();
    return (await response.json()).data.sessions as Array<{ id: string }>;
  };
  const afterLogin = await history();
  await page.goto("/assistant");
  await expect(page.locator("textarea[placeholder='说说宠物和这次照护需求']")).toBeVisible();
  const afterSecondOpen = await history();
  await page.goto("/assistant");
  await expect(page.locator("textarea[placeholder='说说宠物和这次照护需求']")).toBeVisible();
  const afterThirdOpen = await history();

  expect(afterSecondOpen).toHaveLength(afterLogin.length + 1);
  expect(afterThirdOpen).toHaveLength(afterLogin.length + 2);
  expect(new Set(afterThirdOpen.slice(0, 3).map((session) => session.id)).size).toBeGreaterThanOrEqual(3);
});

test("主人用自然表达发布需求后会收到待确认草稿回复", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`139${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await page.request.post("/api/pets", { data: { name: `需求测试猫${Date.now()}`, species: "猫" } });
  await page.goto("/assistant");
  await page.locator("textarea[placeholder='说说宠物和这次照护需求']").fill("我需要明天中午喂我的宠物");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator(".conversation-progress")).toContainText("本次处理进度");
  await expect(page.locator(".conversation-progress")).toContainText("正在生成最终回复");
  await expect(page.locator(".conversation-message.assistant").last()).toContainText("我整理了这次照护需求");
  await expect(page.getByText("服务类型：猫咪上门基础照护")).toBeVisible();
});

test("需求表达不完整时展示最终追问和缺项决策", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`138${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await page.request.post("/api/pets", { data: { name: `追问猫${Date.now()}`, species: "猫", profile: { diet: "每次20克猫粮" } } });
  await page.goto("/assistant");
  await page.locator("textarea[placeholder='说说宠物和这次照护需求']").fill("我希望喂猫，明天，20G");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator(".conversation-message.assistant").last()).toContainText("还需要确认", { timeout: 15_000 });
  const requestMessage = page.locator(".conversation-action-message").filter({ hasText: "我整理了这次照护需求" }).last();
  await expect(requestMessage).toContainText("还需要确认");
  await expect(requestMessage).toContainText("服务地点");
  await expect(requestMessage.getByRole("button", { name: "确认需求并生成规划" })).toHaveCount(0);
});

test("确认完整需求后对话页显示真实照护方案卡", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`136${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  const conversationResponse = await page.request.post("/api/conversations", { data: { fresh: true } });
  expect(conversationResponse.ok()).toBeTruthy();
  const conversationId = (await conversationResponse.json()).data.conversation.conversationId as string;
  await page.goto(`/assistant?conversationId=${conversationId}`);
  await page.locator("textarea[placeholder='说说宠物和这次照护需求']").fill("我有一只猫叫团子");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "确认这只宠物" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "确认这只宠物" }).click();
  await page.locator("textarea[placeholder='说说宠物和这次照护需求']").fill("请明天9点在海淀区上门喂团子，服务60分钟，预算80元，猫粮在厨房柜子里");
  await page.getByRole("button", { name: "发送" }).click();
  const requestCard = page.locator(".conversation-action-message").filter({ hasText: "我整理了这次照护需求" }).last();
  await expect(requestCard).toBeVisible();
  const savedAddress = requestCard.getByRole("button", { name: /使用已保存地址/ });
  if (await savedAddress.count()) {
    await savedAddress.click();
  }
  const confirmRequest = requestCard.getByRole("button", { name: "确认需求并生成规划" });
  await expect(confirmRequest).toBeEnabled();
  await confirmRequest.click();
  // Real DeepSeek may need one retry before the contract validator accepts
  // the draft; keep the assertion bounded while allowing that real path.
  await expect(page.getByRole("heading", { name: /照护方案 v1/ })).toBeVisible({ timeout: 30_000 });
});
