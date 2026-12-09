import { expect, test } from "@playwright/test";

test("手账主人端显示真实空态并等待对话接口回复", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let created = false;
  let streamed = false;
  const conversation = () => ({
    conversationId: "conversation-one", ownerId: "owner-one", revision: 0,
    context: { referenceTime: new Date().toISOString(), pets: [], known: {}, sourceSpans: [] },
    petDrafts: [],
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ data }) });
    if (path === "/api/auth/me") return json({ user: { id: "owner-one", displayName: "测试主人", role: "USER" } });
    if (path === "/api/pets") return json({ pets: [] });
    if (path === "/api/addresses") return json({ addresses: [] });
    if (path === "/api/orders") return json({ orders: [] });
    if (path === "/api/conversations" && route.request().method() === "POST") { created = true; return json({ conversation: conversation() }, 201); }
    if (path === "/api/conversations") return json({ conversation: created ? conversation() : null, messages: [] });
    if (path === "/api/conversations/conversation-one") return json({ conversation: conversation(), messages: [] });
    if (path === "/api/conversations/conversation-one/messages/stream") {
      streamed = true;
      const input = route.request().postDataJSON() as { message: string };
      expect(input.message).toBe("想请人照看我的猫");
      const event = { type: "done", response: { conversationId: "conversation-one", revision: 1, mode: "real", replyMode: "real", text: "可以说说猫咪的名字和照护时间吗？", cards: [], unsupportedService: false } };
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify(event)}\n\n` });
    }
    return json(null, 404);
  });
  await page.goto("/pet-world.html");
  await expect(page.locator("#main-content")).toContainText("还没有服务订单");
  await expect(page.locator("#main-content")).not.toContainText("林溪");
  await page.getByRole("button", { name: "发个需求" }).first().click();
  await expect(page.locator("#main-content")).toContainText("跟小栖说一声");
  await page.locator("#chat-input").fill("想请人照看我的猫");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator("#chat-thread")).toContainText("可以说说猫咪的名字和照护时间吗？");
  expect(created).toBe(true);
  expect(streamed).toBe(true);
  expect(errors).toEqual([]);
});

test("手账只展示当前草稿，并从后续订单分页读取宠物服务历史", async ({ page }) => {
  const oldDraft = { draftId: "draft-one", revision: 1, fields: { name: "旧版名字", species: "猫" }, sourceSpans: [], missingFields: [] };
  const currentDraft = { ...oldDraft, revision: 2, fields: { name: "新版名字", species: "猫" } };
  const pets = [{ id: "pet-one", name: "一一", species: "猫", profile: {} }, { id: "pet-two", name: "二二", species: "猫", profile: {} }];
  const order = (id: string, petId: string) => ({ id, status: "COMPLETED", createdAt: "2026-11-15T08:00:00.000Z", pet: { id: petId, name: petId === "pet-two" ? "二二" : "一一", species: "猫" } });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const json = (data: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
    if (url.pathname === "/api/auth/me") return json({ user: { id: "owner-one", displayName: "测试主人" } });
    if (url.pathname === "/api/auth/view-mode") return json({ mode: "owner" });
    if (url.pathname === "/api/pets") return json({ pets });
    if (url.pathname === "/api/addresses") return json({ addresses: [] });
    if (url.pathname === "/api/orders") return json({ orders: [url.searchParams.get("page") === "2" ? order("order-two", "pet-two") : order("order-one", "pet-one")], pagination: { pageCount: 2 } });
    if (url.pathname === "/api/orders/order-one") return json({ order: { ...order("order-one", "pet-one"), eventsV13: [], visitsV13: [], contractReview: null } });
    if (url.pathname === "/api/orders/order-one/candidates") return json({ candidates: [] });
    if (url.pathname === "/api/orders/order-one/reports/details") return json({ details: null });
    if (url.pathname === "/api/conversations") return json({ conversation: { conversationId: "conversation-one", orderId: null, petDrafts: [currentDraft] }, messages: [{ role: "assistant", text: "请确认宠物信息", card: [{ id: "draft-one", kind: "PET_PROFILE_CONFIRM", mode: "real", data: oldDraft }] }] });
    return json(null);
  });
  await page.goto("/pet-world.html");
  await expect(page.locator("#main-content")).toContainText("一一的照护");
  await page.getByRole("button", { name: "档案" }).click();
  await page.locator("[data-pet-picker-toggle]").click();
  await page.locator('[data-pet-option="pet-two"]').click();
  await expect(page.locator("#main-content")).toContainText("已完成");
  await page.locator('#app-nav button[onclick="navigateTo(\'publish\')"]').click();
  await expect(page.getByTestId("pet-draft-trigger")).toHaveCount(1);
  await expect(page.getByTestId("pet-draft-trigger")).toContainText("新版名字");
  await expect(page.locator("#main-content")).not.toContainText("旧版名字");
  await page.getByTestId("pet-draft-trigger").click();
  await expect(page.getByRole("dialog", { name: "宠物档案草稿详情" }).getByRole("button", { name: "确认并保存这只宠物" })).toHaveCount(1);
});

test("方案版本变化后必须重新勾选报价和取消条款", async ({ page }) => {
  let version = 1;
  const summary = { id: "order-one", status: "PLAN_REVIEW", createdAt: "2026-11-15T08:00:00.000Z", pet: { id: "pet-one", name: "小白", species: "猫" } };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
    if (path === "/api/auth/me") return json({ user: { id: "owner-one", displayName: "测试主人" } });
    if (path === "/api/auth/view-mode") return json({ mode: "owner" });
    if (path === "/api/pets") return json({ pets: [{ id: "pet-one", name: "小白", species: "猫", profile: {} }] });
    if (path === "/api/addresses") return json({ addresses: [] });
    if (path === "/api/orders") return json({ orders: [summary], pagination: { pageCount: 1 } });
    if (path === "/api/conversations") return json({ conversation: null, messages: [] });
    if (path === "/api/orders/order-one") return json({ order: { ...summary, contracts: [], eventsV13: [], visitsV13: [], providerId: "provider-one", priceCents: 6000,
      contractReview: { current: { contractId: `contract-${version}`, contractHash: "a".repeat(64), version, plan: { tasks: [{ title: "喂食", instruction: "按约定喂食" }] } }, budgetCents: 6000, quoteCents: 6000, cancellationProposal: "服务前一天可取消", ownerConfirmed: false, providerConfirmed: false, canOwnerConfirm: true, blockingReasons: [], conflicts: [] } } });
    if (path === "/api/orders/order-one/candidates") return json({ candidates: [] });
    if (path === "/api/orders/order-one/reports/details") return json({ details: null });
    return json(null);
  });
  await page.goto("/pet-world.html");
  await expect(page.locator("#main-content")).toContainText("小白的照护");
  await page.locator('section[onclick="navigateTo(\'agreement\')"]').click();
  await page.getByLabel("我确认上述后端报价").check();
  await page.getByLabel("我同意上述取消条款").check();
  await expect(page.getByRole("button", { name: "确认报价与照护方案" })).toBeEnabled();
  version = 2;
  await page.evaluate(() => (window as unknown as { ownerReload: () => void }).ownerReload());
  await expect(page.locator("#main-content")).toContainText("v2");
  await expect(page.getByLabel("我确认上述后端报价")).not.toBeChecked();
  await expect(page.getByLabel("我同意上述取消条款")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "确认报价与照护方案" })).toBeDisabled();
});

test("报告照片标题作为文字展示，不执行其中的脚本", async ({ page }) => {
  const login = await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  expect(login.ok()).toBe(true);
  await page.goto("/pet-world.html");
  await expect(page.locator("#main-content")).not.toContainText("正在加载手账");

  const title = "照护照片');window.__previewInjected=true;//";
  await page.evaluate((photoTitle) => {
    const runtime = window as unknown as {
      petWorldOwner: Record<string, unknown>;
      navigateTo: (page: string) => void;
    };
    const order = { id: "synthetic-order", status: "COMPLETED", pet: { id: "synthetic-pet", name: "测试猫", species: "猫" } };
    Object.assign(runtime.petWorldOwner, {
      loading: false, order, orders: [order], selectedOrderId: order.id,
      reportDetails: {
        report: { id: "synthetic-report", version: 1, status: "ACCEPTED", contractVersion: 1, snapshot: { items: [] } },
        tasks: [{ id: "synthetic-task", title: photoTitle, fulfillmentState: "EVIDENCE_SUPPORTED", evidences: [{ id: "synthetic-evidence", evidenceRole: "SINGLE", receivedAt: "2026-11-15T08:00:00.000Z" }], issues: [], verifications: [] }],
        billing: [],
      },
    });
    runtime.navigateTo("report");
  }, title);
  await page.locator("[data-photo-preview]").click();
  await expect(page.locator("#modal-photo-title")).toHaveText(title);
  expect(await page.evaluate(() => Boolean((window as unknown as { __previewInjected?: boolean }).__previewInjected))).toBe(false);
});
