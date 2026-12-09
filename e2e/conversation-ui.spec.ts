import { expect, test, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

// 通过浏览器操作验证会话和协议界面，HTTP 响应由测试控制。
const conversationId = "ui-history-session";
const conversationPath = `/api/conversations/${conversationId}`;
const publishUrl = `/mobile/publish?conversationId=${conversationId}`;
const petDraft = (name: string, revision: number) => ({
  draftId: "pet-draft-ui", revision, fields: { name, species: "猫" },
  sourceSpans: [{ field: "name", text: name, source: "owner_message" }], missingFields: ["color"],
});
const requestDraft = (district: string) => ({
  draftId: "request-draft-ui", known: { serviceType: "CAT_HOME_VISIT", district },
  missingRequired: ["preferredStart"], ownerQuestions: ["你希望哪天开始？"],
  sourceSpans: [{ field: "district", text: district, source: "owner_message" }],
});
const card = (kind: string, data: { draftId: string }, mode = "fake") => ({
  id: data.draftId, kind, mode, requiresConfirmation: true, data,
});
const state = (name = "新名字", district = "海淀区", revision = 2) => ({
  conversationId, ownerId: "ui-owner", revision, context: {},
  petDrafts: [petDraft(name, revision)], requestDraft: requestDraft(district),
});
const oldCards = [card("PET_PROFILE_CONFIRM", petDraft("旧名字", 1)), card("REQUEST_CONFIRM", requestDraft("旧区域"))];
const history = [{ id: "old-message", role: "assistant", text: "之前的草稿", card: oldCards, createdAt: "2030-01-01T00:00:00.000Z" }];
const ok = (data: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ data }) });
const error = (status: number, message: string) => ({ status, contentType: "application/json", body: JSON.stringify({ error: { message } }) });
const streamDone = (response: unknown) => ({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ type: "done", response })}\n\n` });

async function login(page: Page) {
  await loginDemoViaForm(page, "A");
  await expect(page).toHaveURL(/\/mobile\/home$/);
}

async function openPublish(page: Page) {
  await page.goto(publishUrl);
  await expect(page.getByRole("heading", { name: "跟小栖说一声", exact: true })).toBeVisible();
}

test("历史参数只请求指定会话，刷新后从持久草稿恢复最新卡片", async ({ page }) => {
  await login(page);
  const requests: string[] = [];
  await page.route(/\/api\/conversations(?:\/|\?|$)/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    return route.fulfill(path === conversationPath && route.request().method() === "GET"
      ? ok({ conversation: state(), messages: history })
      : error(500, "不应读取其他会话或自动确认草稿"));
  });
  await openPublish(page);
  for (let visit = 0; visit < 2; visit += 1) {
    await expect(page.getByText("之前的草稿", { exact: true })).toBeVisible();
    const trigger = page.getByTestId("pet-draft-trigger");
    await expect(trigger).toContainText("新名字");
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "宠物档案草稿详情" });
    await expect(dialog).toContainText("名字：新名字");
    await expect(dialog.getByTestId("pet-card-missing")).toContainText("还缺：毛色");
    await expect(dialog.getByRole("button", { name: "确认并保存这只宠物", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByText("服务区域：海淀区", { exact: true })).toBeVisible();
    await expect(page.getByText("旧名字")).toHaveCount(0);
    await expect(page.getByText("旧区域")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "确认需求并建单", exact: true })).toBeDisabled();
    if (visit === 0) await page.reload();
  }
  expect(requests).toEqual([conversationPath, conversationPath]);
});

test("发送失败后保留待重试消息，重试复用消息 ID 并保留之后输入", async ({ page }) => {
  await login(page);
  const attempts: Array<{ messageId: string; message: string }> = [];
  const updatedCards = [card("PET_PROFILE_CONFIRM", petDraft("更新名字", 3), "real"), card("REQUEST_CONFIRM", requestDraft("朝阳区"), "real")];
  let saved = false;
  await page.route(/\/api\/conversations(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path === conversationPath) {
      const messages = saved ? [
        ...history,
        { id: attempts[0].messageId, role: "user", text: attempts[0].message, createdAt: "2030-01-01T00:01:00.000Z" },
        { id: "saved-reply", role: "assistant", text: "已整理", replyMode: "real", card: updatedCards, createdAt: "2030-01-01T00:01:01.000Z" },
      ] : history;
      return route.fulfill(ok({ conversation: saved ? state("更新名字", "朝阳区", 3) : state(), messages }));
    }
    if (request.method() === "POST" && path === `${conversationPath}/messages/stream`) {
      attempts.push(request.postDataJSON());
      if (attempts.length === 1) return route.fulfill(error(503, "临时不可用"));
      saved = true;
      return route.fulfill(streamDone({ text: "已整理", mode: "real", replyMode: "real", cards: updatedCards }));
    }
    return route.abort();
  });
  await openPublish(page);
  await expect(page.getByTestId("pet-draft-trigger")).toContainText("新名字");
  const input = page.locator("#chat-input");
  const thread = page.locator("#chat-thread");
  await input.fill("第一条消息");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator("#main-content")).toContainText("临时不可用");
  const pending = page.getByRole("alert").filter({ hasText: "上一条消息尚未送达" });
  await expect(pending).toBeVisible();
  await expect(thread.getByText("第一条消息", { exact: true })).toBeVisible();
  await input.fill("之后输入的内容");
  await pending.getByRole("button", { name: "重试", exact: true }).click();
  await expect(pending).toHaveCount(0);
  await expect(input).toHaveValue("之后输入的内容");
  await expect(thread.getByText("第一条消息", { exact: true })).toHaveCount(1);
  await expect(thread.getByText("已整理", { exact: true })).toBeVisible();
  await expect(thread.getByText("模型回复", { exact: true })).toBeVisible();
  const updatedTrigger = page.getByTestId("pet-draft-trigger");
  await expect(updatedTrigger).toContainText("更新名字");
  await updatedTrigger.click();
  const dialog = page.getByRole("dialog", { name: "宠物档案草稿详情" });
  await expect(dialog).toContainText("名字：更新名字");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByText("服务区域：朝阳区", { exact: true })).toBeVisible();
  await expect(updatedTrigger).not.toContainText("· 新名字");
  await expect(page.getByText("名字：新名字", { exact: true })).toHaveCount(0);
  await expect(page.getByText("服务区域：海淀区", { exact: true })).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].message).toBe("第一条消息");
  expect(attempts[0].messageId).toBeTruthy();
  expect(attempts[1]).toEqual(attempts[0]);
});

test("主人必须明确勾选报价与取消条款，旧版本确认失败不显示已生效", async ({ page }) => {
  await login(page);
  const orderId = "ui-review-order";
  const orderPath = `/api/orders/${orderId}`;
  const review = {
    details: { vaccinationStatus: "主人待核实", waterType: "饮用水", suppliesLocation: "储物柜", emergencyPlan: "先联系主人", cancellationTerms: "提前一天联系" },
    budgetCents: 8000, quoteCents: 6000, providerId: "provider-ui",
    current: { contractId: "contract-ui", contractHash: "hash-ui", version: 2, status: "DRAFT" },
    ownerConfirmed: false, providerConfirmed: false, canOwnerConfirm: true, canProviderConfirm: false,
    blockingReasons: [], cancellationProposal: "提前一天联系",
  };
  const order = {
    id: orderId, status: "PLAN_REVIEW", source: "PLATFORM_MATCHED", viewerRole: "owner", priceCents: 6000,
    providerId: "provider-ui", contracts: [], visitsV13: [], eventsV13: [], reportsV13: [], agentSessions: [], contractReview: review,
  };
  await page.route(/\/api\/conversations(?:\/|\?|$)/, (route) => route.fulfill(ok({ conversation: { ...state(), orderId }, messages: history })));
  let submitted: unknown;
  await page.route(/\/api\/orders\/ui-review-order(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET") {
      if (path === orderPath) return route.fulfill(ok({ order }));
      if (path === `${orderPath}/candidates`) return route.fulfill(ok({ candidates: [] }));
      if (path === `${orderPath}/reports/details`) return route.fulfill(ok({ details: null }));
    }
    if (request.method() === "POST" && path === `${orderPath}/contract`) {
      submitted = request.postDataJSON();
      return route.fulfill(error(409, "方案已变更，请重新核对"));
    }
    return route.abort();
  });
  await openPublish(page);
  await page.getByTestId("chat-plan-card").click();
  const main = page.locator("#main-content");
  await expect(main).toContainText(/主人预算\s*[：:]?\s*¥80\.00/);
  await expect(main).toContainText(/(?:服务方)?报价\s*[：:]?\s*¥60\.00/);
  const button = main.getByRole("button", { name: /确认.*(?:报价|方案|协议)/ });
  const quote = main.getByRole("checkbox", { name: /确认.*报价/ });
  const terms = main.getByRole("checkbox", { name: /同意.*取消条款/ });
  await expect(button).toBeDisabled();
  await quote.check();
  await expect(button).toBeDisabled();
  await terms.check();
  await expect(button).toBeEnabled();
  review.current.contractId = "contract-ui-new";
  review.current.contractHash = "hash-ui-new";
  review.details.waterType = "服务端更新的饮水信息";
  review.quoteCents = 6500;
  expect(submitted).toBeUndefined();
  await button.click();
  await expect(main).toContainText("方案已变更，请重新核对");
  await expect(main.getByText(/双方已确认|方案已生效/)).toHaveCount(0);
  expect(submitted).toEqual({ action: "approve", contractId: "contract-ui", contractHash: "hash-ui", quoteCents: 6000, acceptQuote: true, acceptCancellationTerms: true });
});
