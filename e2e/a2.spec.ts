import { test, expect, type Page } from "@playwright/test";

async function loginFreshOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`137${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/assistant$/);
}

async function prepareOwnerReview(page: Page, orderId: string) {
  const details = await page.request.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: {
    serviceType: "CAT_HOME_VISIT", preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8000,
    vaccinationStatus: "主人已提供疫苗记录，服务方接单时核对", waterType: "瓶装饮用水", suppliesLocation: "客厅指定收纳柜",
    emergencyPlan: "异常联系主人；主人失联时联系平台人工，按双方确认授权处理", cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费",
    foodBrand: "联调猫粮", feedingAmountG: 30,
  } } });
  expect(details.ok(), await details.text()).toBeTruthy();
  let order = (await (await page.request.get(`/api/orders/${orderId}`)).json()).data.order;
  if (!order.providerId) {
    const response = await page.request.get(`/api/orders/${orderId}/candidates`);
    const candidates = (await response.json()).data.candidates as Array<{ providerId: string; providerName: string }>;
    const provider = candidates.find((item) => item.providerName === "山野照护示例店");
    expect(provider).toBeTruthy();
    const selected = await page.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: provider!.providerId } });
    expect(selected.ok(), await selected.text()).toBeTruthy();
    order = (await (await page.request.get(`/api/orders/${orderId}`)).json()).data.order;
  }
  const review = order.contractReview;
  expect(review.blockingReasons).toEqual([]);
  const consent = { contractId: review.current.contractId as string, contractHash: review.current.contractHash as string, quoteCents: review.quoteCents as number, acceptQuote: true, acceptCancellationTerms: true };
  const approval = await page.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", ...consent } });
  expect(approval.ok(), await approval.text()).toBeTruthy();
  const confirmed = (await (await page.request.get(`/api/orders/${orderId}`)).json()).data.order;
  expect(confirmed.contracts[0].approvalStatus).toBe("OWNER_CONFIRMED");
  expect(confirmed.contractReview.providerConfirmed).toBe(false);
  return consent;
}

test("新用户在对话中确认两张宠物卡后只写入两只宠物", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto("/login");
  const phone = `139${String(Date.now()).slice(-8)}`;
  await page.getByLabel("手机号", { exact: true }).fill(phone);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  await page.goto("/pets");
  await expect(page.getByText("还没有宠物档案")).toBeVisible();
  await page.getByRole("link", { name: "在对话里添加宠物" }).click();
  await expect(page).toHaveURL(/\/assistant$/);

  await page.locator("textarea[placeholder='说说宠物和这次照护需求']")
    .fill("我有两只猫：小雪是白色猫，怕生；小墨是黑色猫，亲人。");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const draftCards = page.locator("section.ui-card").filter({ has: page.getByRole("heading", { name: "宠物档案草稿" }) });
  await expect(draftCards).toHaveCount(2);
  const snow = draftCards.filter({ hasText: "小雪" });
  const ink = draftCards.filter({ hasText: "小墨" });
  await expect(snow).toHaveCount(1);
  await expect(ink).toHaveCount(1);
  await snow.getByRole("button", { name: "确认这只宠物" }).click();
  await expect(draftCards).toHaveCount(1);
  await ink.getByRole("button", { name: "确认这只宠物" }).click();
  await expect(draftCards).toHaveCount(0);

  await page.goto("/pets");
  await page.reload();
  const savedPets = page.locator("main.page-content section.ui-card");
  await expect(savedPets).toHaveCount(2);
  await expect(savedPets.filter({ has: page.getByRole("heading", { name: "小雪", exact: true }) })).toHaveCount(1);
  await expect(savedPets.filter({ has: page.getByRole("heading", { name: "小墨", exact: true }) })).toHaveCount(1);
  await context.close();
});

test("两个浏览器上下文完成平台单到 CONFIRMED 并生成上门任务", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const providerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const provider = await providerContext.newPage();
  await loginFreshOwner(owner);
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
  const consent = await prepareOwnerReview(owner, orderId);
  await provider.goto("/login");
  await Promise.all([
    provider.waitForResponse((response) => response.url().endsWith("/api/auth/demo") && response.request().method() === "POST"),
    provider.getByRole("button", { name: "进入 C", exact: true }).click(),
  ]);
  await expect(provider).toHaveURL(/\/assistant$/);
  const accepted = await provider.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent });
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
  await loginFreshOwner(owner);
  const ownerUser = (await (await owner.request.get("/api/auth/me")).json()).data.user as { id: string };
  const petResponse = await owner.request.post("/api/pets", { data: { name: `自有单猫${Date.now()}`, species: "猫", profile: { personality: "亲人" } } });
  expect(petResponse.ok()).toBeTruthy();
  const petId = ((await petResponse.json()).data.pet as { id: string }).id;

  await merchant.goto("/login");
  await merchant.getByRole("button", { name: "进入 C", exact: true }).click();
  await expect(merchant).toHaveURL(/\/assistant$/);
  const providersResponse = await merchant.request.get("/api/providers?type=business&serviceType=CAT_HOME_VISIT&district=海淀区&species=猫");
  expect(providersResponse.ok()).toBeTruthy();
  const provider = ((await providersResponse.json()).data.providers as Array<{ id: string; hasBookingAccount: boolean }>).find((item) => item.hasBookingAccount);
  expect(provider).toBeTruthy();
  const created = await merchant.request.post("/api/orders/merchant", { data: { ownerId: ownerUser.id, petId, providerId: provider!.id, district: "海淀区", requestRaw: "商家自有客户的猫咪上门照护" } });
  expect(created.ok()).toBeTruthy();
  const orderId = ((await created.json()).data.order as { id: string }).id;
  const consent = await prepareOwnerReview(owner, orderId);
  const accepted = await merchant.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent });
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

test("主人用自然表达发布需求后会看到待确认照护方案", async ({ page }) => {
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
  await expect(page.getByRole("heading", { name: "照护方案" })).toBeVisible();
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
  const requestCard = page.locator("section.ui-card").filter({ has: page.getByRole("heading", { name: "照护方案", exact: true }) });
  await expect(requestCard).toBeVisible();
  await expect(requestCard).toContainText("待补充");
  await expect(requestCard).toContainText("服务地点");
  await expect(requestCard.getByRole("link", { name: /选择或更换服务地址/ })).toBeVisible();
});

test("确认完整需求后对话页显示真实照护方案卡", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("手机号").fill(`136${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码").fill("246810");
  await page.getByRole("button", { name: "进入山海同栖" }).click();
  await expect(page).toHaveURL(/\/assistant$/);
  // A long decimal suffix looks like a phone number to the privacy redactor.
  const petName = `规划展示猫${Date.now().toString(36)}`;
  const petResponse = await page.request.post("/api/pets", { data: { name: petName, species: "猫" } });
  expect(petResponse.ok()).toBeTruthy();
  await page.goto("/assistant");
  await page.locator("textarea[placeholder='说说宠物和这次照护需求']").fill(`请明天9点在海淀区上门喂${petName}，照护1小时，预算80元，猫粮在厨房柜子里`);
  await page.getByRole("button", { name: "发送" }).click();
  const requestCard = page.locator("section.ui-card").filter({ has: page.getByRole("heading", { name: "照护方案", exact: true }) });
  await expect(requestCard).toBeVisible();
  const addressLink = requestCard.getByRole("link", { name: /选择或更换服务地址/ });
  const href = await addressLink.getAttribute("href");
  expect(href).toBeTruthy();
  const conversationId = new URL(href!, "http://localhost").searchParams.get("conversationId");
  expect(conversationId).toBeTruthy();
  const address = await page.request.post("/api/addresses", { data: { label: "家", district: "海淀区", detail: "测试路一号楼 101 室", isDefault: true } });
  expect(address.ok(), await address.text()).toBeTruthy();
  // Address navigation is covered separately; a full navigation avoids dev Fast Refresh interrupting this setup step.
  await page.goto(href!);
  await page.getByRole("button", { name: "使用此地址" }).click();
  await expect(page).toHaveURL(new RegExp(`/assistant\\?conversationId=${conversationId}`));
  const confirmRequest = page.locator("section.ui-card").filter({ has: page.getByRole("heading", { name: "照护方案", exact: true }) }).getByRole("button", { name: "确认需求并建单" });
  await expect(confirmRequest).toBeEnabled();
  await confirmRequest.click();
  // Real DeepSeek may need one retry before the contract validator accepts
  // the draft; keep the assertion bounded while allowing that real path.
  await expect(page.getByRole("heading", { name: /照护方案 v\d+/ })).toBeVisible({ timeout: 30_000 });
});
