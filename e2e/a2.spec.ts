import { expect, test, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

const mobileViewport = { width: 390, height: 844 };
const publishUrl = "/mobile/publish";
const draftTimeout = { timeout: 60_000 };

test.use({ viewport: mobileViewport });

async function loginFreshOwner(page: Page, prefix = "137") {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`${prefix}${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill(process.env.DEV_OTP_CODE ?? "246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/home$/);
  await expect(page.locator("#role-pill")).toHaveText("主人");
}

function main(page: Page) {
  return page.locator("#main-content");
}

function nav(page: Page) {
  return page.locator("#app-nav");
}

function petDrafts(page: Page) {
  return main(page).getByTestId("pet-draft-trigger");
}

function requestDraft(page: Page) {
  return main(page).locator("section").filter({
    has: page.getByRole("heading", { name: "照护方案 · 需求草稿", exact: true }),
  });
}

async function openPublish(page: Page) {
  await page.goto(publishUrl);
  await expect(page).toHaveURL(/\/mobile\/publish$/);
  await expect(main(page).getByRole("heading", { name: "跟小栖说一声", exact: true })).toBeVisible();
  await expect(page.locator("#chat-input")).toBeVisible();
}

async function sendChat(page: Page, text: string) {
  await page.locator("#chat-input").fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

async function createPet(page: Page, name: string, profile?: { personality?: string; diet?: string }) {
  const response = await page.request.post("/api/pets", { data: { name, species: "猫", profile } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).data.pet as { id: string; name: string };
}

async function getOrder(page: Page, orderId: string) {
  const response = await page.request.get(`/api/orders/${orderId}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).data.order;
}

async function prepareOwnerReview(page: Page, orderId: string) {
  const details = await page.request.post(`/api/orders/${orderId}/contract`, {
    data: {
      action: "update_details",
      details: {
        serviceType: "CAT_HOME_VISIT",
        preferredStart: "2030-01-02T09:00:00+08:00",
        preferredEnd: "2030-01-02T10:00:00+08:00",
        district: "海淀区",
        budgetCents: 8000,
        vaccinationStatus: "主人已提供疫苗记录，服务方接单时核对",
        waterType: "瓶装饮用水",
        suppliesLocation: "客厅指定收纳柜",
        emergencyPlan: "异常联系主人；主人失联时联系平台人工，按双方确认授权处理",
        cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费",
        foodBrand: "联调猫粮",
        feedingAmountG: 30,
      },
    },
  });
  expect(details.ok(), await details.text()).toBeTruthy();
  let order = await getOrder(page, orderId);
  if (!order.providerId) {
    const response = await page.request.get(`/api/orders/${orderId}/candidates`);
    expect(response.ok(), await response.text()).toBeTruthy();
    const candidates = (await response.json()).data.candidates as Array<{ providerId: string; providerName: string }>;
    const provider = candidates.find((item) => item.providerName === "山野照护示例店");
    expect(provider).toBeTruthy();
    const selected = await page.request.post(`/api/orders/${orderId}/select-provider`, {
      data: { providerId: provider!.providerId },
    });
    expect(selected.ok(), await selected.text()).toBeTruthy();
    order = await getOrder(page, orderId);
  }
  const review = order.contractReview;
  expect(review.blockingReasons).toEqual([]);
  const consent = {
    contractId: review.current.contractId as string,
    contractHash: review.current.contractHash as string,
    quoteCents: review.quoteCents as number,
    acceptQuote: true,
    acceptCancellationTerms: true,
  };
  const approval = await page.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", ...consent } });
  expect(approval.ok(), await approval.text()).toBeTruthy();
  const confirmed = await getOrder(page, orderId);
  expect(confirmed.contracts[0].approvalStatus).toBe("OWNER_CONFIRMED");
  expect(confirmed.contractReview.providerConfirmed).toBe(false);
  return consent;
}

async function expectOwnerOrder(page: Page, orderId: string, petName: string) {
  await page.goto("/mobile/me");
  await expect(main(page)).toContainText("我的手账屋");
  await page.getByTestId("me-orders-entry").click();
  const card = main(page).locator(`[data-order-card="${orderId}"]`);
  await expect(card).toContainText(petName);
  await card.getByRole("button", { name: "查看订单详情", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/service\?.*orderId=[^&]+/);
  expect(new URL(page.url()).searchParams.get("orderId")).toBe(orderId);
  await expect(main(page)).toContainText(orderId);
  await expect(main(page)).toContainText(petName);
}

async function expectSitterTaskLine(page: Page) {
  await page.goto("/mobile");
  if (await page.locator("#role-pill").textContent() !== "宠托师") await page.getByRole("button", { name: "切换身份", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/sitter$/);
  await expect(page.locator("#role-pill")).toHaveText("宠托师");
  await expect(main(page)).toContainText("可接任务");
  await nav(page).getByRole("button", { name: "任务线", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/sitter$/);
}

async function ownerHistory(page: Page) {
  const response = await page.request.get("/api/me/history?mode=owner");
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).data.sessions as Array<{ id: string }>;
}

test("新用户在对话中确认两张宠物卡后只写入两只宠物", async ({ page }) => {
  await loginFreshOwner(page, "139");
  await page.goto("/pets");
  await expect(page).toHaveURL(/\/mobile\/archive$/);
  await expect(main(page)).toContainText("还没有毛孩子档案");
  await main(page).getByRole("button", { name: "新建档案", exact: true }).click();
  await page.getByRole("dialog", { name: "新建档案" }).getByRole("button", { name: "去对话创建" }).click();
  await expect(page).toHaveURL(/\/mobile\/publish$/);
  await sendChat(page, "我有两只猫：小雪是白色猫，怕生；小墨是黑色猫，亲人。");

  const drafts = petDrafts(page);
  await expect(drafts).toHaveCount(2, draftTimeout);
  const snow = drafts.filter({ hasText: "小雪" });
  const ink = drafts.filter({ hasText: "小墨" });
  await expect(snow).toHaveCount(1);
  await expect(ink).toHaveCount(1);
  await snow.click();
  const dialog = page.getByRole("dialog", { name: "宠物档案草稿详情" });
  await expect(dialog).toContainText("名字：小雪");
  await dialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
  await expect(drafts).toHaveCount(1);
  await ink.click();
  await expect(dialog).toContainText("名字：小墨");
  await dialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
  await expect(drafts).toHaveCount(0);

  await page.goto("/mobile/me");
  await page.reload();
  const stats = main(page).locator("[data-wallet]");
  await expect(stats).toContainText(/2\s*毛孩子/);
  await expect(stats).toContainText(/0\s*照护订单/);
  await nav(page).getByRole("button", { name: "档案", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/archive$/);
  const saved = (await (await page.request.get("/api/pets")).json()).data.pets as Array<{ id: string; name: string }>;
  expect(saved.map((pet) => pet.name).sort()).toEqual(["小墨", "小雪"].sort());
  for (const pet of saved) {
    await main(page).locator("[data-pet-picker-toggle]").click();
    await main(page).locator(`[data-pet-option="${pet.id}"]`).click();
    await expect(main(page).getByRole("heading", { name: pet.name, exact: true })).toBeVisible();
  }
});

test("两个浏览器上下文完成平台单到 CONFIRMED 并生成上门任务", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: mobileViewport });
  const providerContext = await browser.newContext({ viewport: mobileViewport });
  try {
    const owner = await ownerContext.newPage();
    const provider = await providerContext.newPage();
    await loginFreshOwner(owner);
    const pet = await createPet(owner, `联调猫${Date.now().toString(36)}`, { personality: "温顺", diet: "每次30克猫粮" });
    const conversation = await owner.request.post("/api/conversations", { data: {} });
    expect(conversation.ok(), await conversation.text()).toBeTruthy();
    const conversationId = (await conversation.json()).data.conversation.conversationId as string;
    const message = await owner.request.post(`/api/conversations/${conversationId}/messages`, {
      data: { messageId: `request-${Date.now()}`, message: `给${pet.name}安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算80元。` },
    });
    expect(message.ok(), await message.text()).toBeTruthy();
    const created = await owner.request.post("/api/orders/from-conversation", { data: { conversationId, petId: pet.id } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const orderId = (await created.json()).data.order.id as string;
    const consent = await prepareOwnerReview(owner, orderId);
    await loginDemoViaForm(provider, "C");
    await expect(provider).toHaveURL(/\/mobile\/home$/);
    const accepted = await provider.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
    const body = (await accepted.json()).data;
    expect(body.order.status).toBe("CONFIRMED");
    expect(body.visit.id).toBeTruthy();
    expect(body.tasks.length).toBeGreaterThan(0);
    const final = await getOrder(owner, orderId);
    expect(final.status).toBe("CONFIRMED");
    expect(final.pet.id).toBe(pet.id);
    await expectOwnerOrder(owner, orderId, pet.name);
    await expectSitterTaskLine(provider);
  } finally {
    await Promise.all([ownerContext.close(), providerContext.close()]);
  }
});

test("商家自有单由宠主确认协议后由绑定商家接单", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: mobileViewport });
  const merchantContext = await browser.newContext({ viewport: mobileViewport });
  try {
    const owner = await ownerContext.newPage();
    const merchant = await merchantContext.newPage();
    await loginFreshOwner(owner);
    const me = await owner.request.get("/api/auth/me");
    expect(me.ok(), await me.text()).toBeTruthy();
    const ownerId = (await me.json()).data.user.id as string;
    const pet = await createPet(owner, `自有单猫${Date.now().toString(36)}`, { personality: "亲人" });
    await loginDemoViaForm(merchant, "C");
    await expect(merchant).toHaveURL(/\/mobile\/home$/);
    const providers = await merchant.request.get("/api/providers", {
      params: { type: "business", serviceType: "CAT_HOME_VISIT", district: "海淀区", species: "猫" },
    });
    expect(providers.ok(), await providers.text()).toBeTruthy();
    const provider = ((await providers.json()).data.providers as Array<{ id: string; hasBookingAccount: boolean }>)
      .find((item) => item.hasBookingAccount);
    expect(provider).toBeTruthy();
    const created = await merchant.request.post("/api/orders/merchant", {
      data: { ownerId, petId: pet.id, providerId: provider!.id, district: "海淀区", requestRaw: "商家自有客户的猫咪上门照护" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
    const orderId = (await created.json()).data.order.id as string;
    const consent = await prepareOwnerReview(owner, orderId);
    const accepted = await merchant.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
    const body = (await accepted.json()).data;
    expect(body.order.source).toBe("MERCHANT_OWNED");
    expect(body.order.status).toBe("CONFIRMED");
    expect(body.order.providerId).toBe(provider!.id);
    expect(body.visit.id).toBeTruthy();
    expect(body.tasks.length).toBeGreaterThan(0);
    await expectOwnerOrder(owner, orderId, pet.name);
    await expectSitterTaskLine(merchant);
  } finally {
    await Promise.all([ownerContext.close(), merchantContext.close()]);
  }
});

test("主人与宠托师身份的导航和历史抽屉按当前身份过滤", async ({ page }) => {
  await loginDemoViaForm(page, "A");
  await expect(page).toHaveURL(/\/mobile\/home$/);
  const mode = await page.request.post("/api/auth/view-mode", { data: { mode: "owner" } });
  expect(mode.ok(), await mode.text()).toBeTruthy();
  await page.goto("/assistant");
  await expect(page).toHaveURL(/\/mobile\/publish$/);
  await expect(page.locator("#role-pill")).toHaveText("主人");
  await expect(nav(page)).toContainText("发需求");
  const historyTrigger = page.getByRole("button", { name: /历史会话|历史记录/ });
  await historyTrigger.click();
  const history = page.locator("#history-drawer");
  await expect(history).toBeVisible();
  await history.getByRole("button", { name: "关闭历史会话", exact: true }).click();
  await expect(history).toHaveAttribute("aria-hidden", "true");

  await page.getByRole("button", { name: "切换身份", exact: true }).click();
  await expect(page.locator("#role-pill")).toHaveText("宠托师");
  await expect(page).toHaveURL(/\/mobile\/sitter$/);
  await expect(main(page)).toContainText("可接任务");
  await expect(nav(page)).toContainText("任务线");
  await expect(nav(page)).not.toContainText("发需求");
  await historyTrigger.click();
  await expect(history).toContainText("已完成的服务订单");
  await history.getByRole("button", { name: "关闭历史会话", exact: true }).click();
  await expect(history).toHaveAttribute("aria-hidden", "true");

  await page.getByRole("button", { name: "切换身份", exact: true }).click();
  await expect(page.locator("#role-pill")).toHaveText("主人");
  await expect(nav(page)).toContainText("档案");
  await expect(nav(page)).toContainText("发需求");
  await expect(nav(page)).not.toContainText("任务线");
});

test("对话编辑区固定在底部且没有外围卡片边界", async ({ page }) => {
  await loginFreshOwner(page, "135");
  await openPublish(page);
  const input = page.locator("#chat-input");
  const send = page.getByRole("button", { name: "发送", exact: true });
  const bottomNav = nav(page);
  await expect(send).toBeVisible();
  await expect(bottomNav).toBeVisible();
  await expect(main(page).locator("#chat-thread")).toBeVisible();
  await expect(input.locator("xpath=ancestor::section[contains(concat(' ', normalize-space(@class), ' '), ' scrap-card ')]")).toHaveCount(0);
  await expect(main(page).locator("#chat-input")).toHaveCount(0);

  const inputBox = (await input.boundingBox())!;
  const sendBox = (await send.boundingBox())!;
  const navBox = (await bottomNav.boundingBox())!;
  expect(Math.abs(mobileViewport.height - (navBox.y + navBox.height))).toBeLessThanOrEqual(32);
  expect(Math.abs(navBox.y - (inputBox.y + inputBox.height))).toBeLessThanOrEqual(48);
  expect(sendBox.y).toBeLessThan(inputBox.y + inputBox.height);
  expect(sendBox.y + sendBox.height).toBeGreaterThan(inputBox.y);

  await page.getByTestId("mini-address-pill").click();
  const addrDialog = page.getByRole("dialog", { name: "本次服务地址" });
  await expect(addrDialog).toBeVisible();
  await addrDialog.getByLabel("详细地址", { exact: true }).scrollIntoViewIfNeeded();
  await addrDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(input).toBeInViewport();
  await expect.poll(async () => Math.abs((await input.boundingBox())!.y - inputBox.y)).toBeLessThanOrEqual(1);
});

test("重新打开主人对话会继续当前会话且历史列表保留同一条记录", async ({ page }) => {
  await loginFreshOwner(page);
  await openPublish(page);
  const before = await ownerHistory(page);
  const existing = new Set(before.map((session) => session.id));
  const message = "我需要明天中午喂我的宠物";
  await sendChat(page, message);
  const thread = main(page).locator("#chat-thread");
  await expect(thread.getByText(message, { exact: true })).toBeVisible();
  await expect(thread.locator(".chat-msg").nth(1)).toBeVisible(draftTimeout);

  const created = (await ownerHistory(page)).filter((session) => !existing.has(session.id));
  expect(created).toHaveLength(1);
  for (let open = 0; open < 2; open += 1) {
    await openPublish(page);
    await expect(thread.getByText(message, { exact: true })).toBeVisible();
    await expect(thread.locator(".chat-msg").nth(1)).toBeVisible();
    const sessions = await ownerHistory(page);
    expect(sessions.filter((session) => !existing.has(session.id)).map((session) => session.id)).toEqual([created[0].id]);
  }
});

test("主人用自然表达发布需求后会看到待确认照护方案", async ({ page }) => {
  await loginFreshOwner(page, "139");
  await createPet(page, `需求测试猫${Date.now().toString(36)}`);
  await openPublish(page);
  await sendChat(page, "我需要明天中午喂我的宠物");
  const draft = requestDraft(page);
  await expect(draft).toBeVisible(draftTimeout);
  await expect(draft.getByText(/服务类型：.*上门.*照护/)).toBeVisible();
  await expect(draft.getByText("仅为草稿；价格与协议由双方另行确认。", { exact: true })).toBeVisible();
  await expect(main(page).getByTestId("chat-progress")).toHaveCount(0);
  await expect(main(page).getByText("小栖正在整理", { exact: true })).toBeHidden();
});

test("需求表达不完整时展示最终追问和缺项决策", async ({ page }) => {
  await loginFreshOwner(page, "138");
  await createPet(page, `追问猫${Date.now().toString(36)}`, { diet: "每次20克猫粮" });
  await openPublish(page);
  await sendChat(page, "我希望喂猫，明天，20G");
  const draft = requestDraft(page);
  await expect(draft).toBeVisible(draftTimeout);
  await expect(draft.getByText(/待补充：.*服务地址/)).toBeVisible();
  await expect(draft.getByRole("button", { name: "确认需求并建单", exact: true })).toBeDisabled();
  await expect(main(page).locator("#chat-thread .chat-msg").nth(1)).toBeVisible();
  await page.getByTestId("mini-address-pill").click();
  const addrDialog = page.getByRole("dialog", { name: "本次服务地址" });
  await expect(addrDialog.getByRole("heading", { name: "本次服务地址", exact: true })).toBeVisible();
  await expect(addrDialog.getByRole("link", { name: /管理常用地址/ })).toBeVisible();
});

test("确认完整需求后对话页显示真实照护方案卡", async ({ page }) => {
  await loginFreshOwner(page, "136");
  const pet = await createPet(page, `规划展示猫${Date.now().toString(36)}`);
  const address = await page.request.post("/api/addresses", {
    data: { label: "家", district: "海淀区", detail: "测试路一号楼 101 室", isDefault: true },
  });
  expect(address.ok(), await address.text()).toBeTruthy();
  const savedAddressId = (await address.json()).data.address.id as string;
  await openPublish(page);
  await sendChat(page, `请明天9点在海淀区上门喂${pet.name}，照护1小时，预算80元，猫粮在厨房柜子里`);
  const draft = requestDraft(page);
  await expect(draft).toBeVisible(draftTimeout);
  await page.getByTestId("mini-address-pill").click();
  const addressDialog = page.getByRole("dialog", { name: "本次服务地址" });
  await expect(addressDialog).toBeVisible();
  const selector = addressDialog.getByRole("combobox", { name: "选择服务地址", exact: true });
  await selector.selectOption(savedAddressId);
  await addressDialog.getByRole("button", { name: "使用", exact: true }).click();
  await expect(addressDialog).toHaveCount(0);
  await expect(page.getByTestId("mini-address-pill")).toHaveCount(0);

  const confirm = draft.getByRole("button", { name: "确认需求并建单", exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page).toHaveURL(/\/mobile\/publish\?view=agreement(?:&|$)/, { timeout: 30_000 });
  await nav(page).getByRole("button", { name: "发需求", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/publish$/);
  const plan = main(page).getByTestId("chat-plan-card");
  await expect(plan.getByRole("heading", { name: /^照护规划 v\d+$/ })).toBeVisible({ timeout: 30_000 });
  await expect(plan).toContainText(pet.name);
  await expect(plan).toContainText("双方确认前仅是草案");
  await expect(draft).toHaveCount(0);
});
