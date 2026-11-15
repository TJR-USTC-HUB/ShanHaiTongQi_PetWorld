import { expect, test, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

// These tests mock only the conversation HTTP boundary to exercise UI behavior;
// they do not claim that order creation or the care workflow succeeded.
const conversationId = "ui-history-session";
const petDraft = (name: string, revision: number) => ({
  draftId: "pet-draft-ui", revision, fields: { name, species: "猫" },
  sourceSpans: [{ field: "name", text: name, source: "owner_message" }], missingFields: ["color"],
});
const requestDraft = (district: string) => ({
  draftId: "request-draft-ui", known: { serviceType: "CAT_HOME_VISIT", district },
  missingRequired: ["preferredStart"], ownerQuestions: ["你希望哪天开始？"],
  sourceSpans: [{ field: "district", text: district, source: "owner_message" }],
});
const card = (kind: string, data: { draftId: string }) => ({ id: data.draftId, kind, mode: "fake", requiresConfirmation: true, data });
const state = (name = "新名字", district = "海淀区") => ({
  conversationId, ownerId: "ui-owner", revision: 2, context: {}, petDrafts: [petDraft(name, 2)], requestDraft: requestDraft(district),
});
const oldCards = [card("PET_PROFILE_CONFIRM", petDraft("旧名字", 1)), card("REQUEST_CONFIRM", requestDraft("旧区域"))];
const history = [{ id: "old-message", role: "assistant", text: "之前的草稿", card: oldCards, createdAt: "2030-01-01T00:00:00.000Z" }];
const ok = (data: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ data }) });
const streamDone = (response: unknown) => ({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ type: "done", response })}\n\n` });

async function login(page: Page) {
  await page.goto("/login");
  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/assistant$/);
}

test("历史参数只请求指定会话，刷新后从持久草稿恢复最新卡片", async ({ page }) => {
  await login(page);
  const requests: string[] = [];
  await page.route(/\/api\/conversations(?:\/|\?|$)/, async (route) => {
    requests.push(new URL(route.request().url()).pathname);
    if (new URL(route.request().url()).pathname === `/api/conversations/${conversationId}`) {
      await route.fulfill(ok({ conversation: state(), messages: history }));
    } else {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "不应读取其他会话" } }) });
    }
  });
  await page.goto(`/assistant?conversationId=${conversationId}`);
  for (let i = 0; i < 2; i++) {
    await expect(page.getByText("名字：新名字", { exact: true })).toBeVisible();
    await expect(page.getByText("服务区域：海淀区", { exact: true })).toBeVisible();
    await expect(page.getByText("待补充：毛色", { exact: true })).toBeVisible();
    await expect(page.getByText("旧名字", { exact: false })).toHaveCount(0);
    await expect(page.getByText("旧区域", { exact: false })).toHaveCount(0);
    if (i === 0) await page.reload();
  }
  expect(requests).toEqual([`/api/conversations/${conversationId}`, `/api/conversations/${conversationId}`]);
});

test("发送失败保留文字，重试复用消息 ID 并保留之后输入", async ({ page }) => {
  await login(page);
  const attempts: Array<{ messageId: string; message: string }> = [];
  await page.route("**/api/conversations/**", async (route) => {
    if (route.request().method() === "GET") return route.fulfill(ok({ conversation: state(), messages: history }));
    if (route.request().method() === "POST" && new URL(route.request().url()).pathname.endsWith("/messages/stream")) {
      attempts.push(route.request().postDataJSON());
      if (attempts.length === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "临时不可用" } }) });
      return route.fulfill(streamDone({ text: "已整理", mode: "real", replyMode: "real", cards: [card("PET_PROFILE_CONFIRM", petDraft("更新名字", 3)), card("REQUEST_CONFIRM", requestDraft("朝阳区"))] }));
    }
    return route.abort();
  });
  await page.goto(`/assistant?conversationId=${conversationId}`);
  const input = page.getByPlaceholder("说说宠物和这次照护需求");
  await input.fill("第一条消息");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByText("临时不可用")).toBeVisible();
  await expect(input).toHaveValue("第一条消息");
  await input.fill("之后输入的内容");
  await page.getByRole("button", { name: "重试未送达的消息" }).click();
  await expect(input).toHaveValue("之后输入的内容");
  await expect(page.getByText("名字：更新名字", { exact: true })).toBeVisible();
  await expect(page.getByText("服务区域：朝阳区", { exact: true })).toBeVisible();
  await expect(page.getByText("本次：模型生成回复")).toBeVisible();
  await expect(page.getByText("名字：新名字", { exact: true })).toHaveCount(0);
  await expect(page.getByText("服务区域：海淀区", { exact: true })).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].message).toBe("第一条消息");
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0].messageId).toBeTruthy();
});

test("主人必须明确勾选报价与取消条款，旧版本确认失败不显示已生效", async ({ page }) => {
  await login(page);
  const orderId = "ui-review-order";
  const review = { details: { vaccinationStatus: "主人待核实", waterType: "饮用水", suppliesLocation: "储物柜", emergencyPlan: "先联系主人", cancellationTerms: "提前一天联系" }, budgetCents: 8000, quoteCents: 6000, providerId: "provider-ui", current: { contractId: "contract-ui", contractHash: "hash-ui", version: 2, status: "DRAFT" }, ownerConfirmed: false, providerConfirmed: false, canOwnerConfirm: true, canProviderConfirm: false, blockingReasons: [], cancellationProposal: "提前一天联系" };
  const order = { id: orderId, status: "PLAN_REVIEW", source: "PLATFORM_MATCHED", viewerRole: "owner", priceCents: 6000, providerId: "provider-ui", contracts: [], visitsV13: [], eventsV13: [], reportsV13: [], agentSessions: [], contractReview: review };
  await page.route("**/api/conversations/**", (route) => route.fulfill(ok({ conversation: { ...state(), orderId }, messages: history })));
  let submitted: unknown;
  await page.route(/\/api\/orders\/ui-review-order(?:\/|\?|$)/, async (route) => {
    if (route.request().method() === "GET") return route.fulfill(ok({ order }));
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { message: "方案已变更，请重新核对" } }) });
  });
  await page.goto(`/assistant?conversationId=${conversationId}`);
  await expect(page.getByText("主人预算：¥80.00")).toBeVisible();
  await expect(page.getByText("服务方报价：¥60.00")).toBeVisible();
  const button = page.getByRole("button", { name: "确认报价与照护方案" });
  await expect(button).toBeDisabled();
  await page.getByLabel("我确认上述报价").check();
  await expect(button).toBeDisabled();
  await page.getByLabel("我同意上述取消条款").check();
  await page.getByLabel("疫苗情况", { exact: true }).fill("正在填写的新资料");
  review.current.contractId = "contract-ui-new";
  review.current.contractHash = "hash-ui-new";
  review.details.waterType = "服务端更新的饮水信息";
  review.quoteCents = 6500;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("服务方报价：¥65.00")).toBeVisible();
  await expect(page.getByLabel("疫苗情况", { exact: true })).toHaveValue("正在填写的新资料");
  await expect(page.getByLabel("饮水类型", { exact: true })).toHaveValue("服务端更新的饮水信息");
  await expect(page.getByLabel("我确认上述报价")).not.toBeChecked();
  await expect(page.getByLabel("我同意上述取消条款")).not.toBeChecked();
  await expect(button).toBeDisabled();
  await page.getByLabel("我确认上述报价").check();
  await page.getByLabel("我同意上述取消条款").check();
  await button.click();
  await expect(page.getByText("方案已变更，请重新核对")).toBeVisible();
  await expect(page.getByText("双方已确认，方案已生效")).toHaveCount(0);
  expect(submitted).toEqual({ action: "approve", contractId: "contract-ui-new", contractHash: "hash-ui-new", quoteCents: 6500, acceptQuote: true, acceptCancellationTerms: true });
});
