import { expect, type APIResponse, type Browser, type Page } from "@playwright/test";

export async function json<T>(response: APIResponse, label: string): Promise<T> {
  if (!response.ok()) throw new Error(`${label}: ${response.status()} ${await response.text()}`);
  return (await response.json() as { data: T }).data;
}

export type AcceptedOrder = { orderId: string; petName: string; visitId: string; tasks: Array<{ id: string; code: string; title: string; instruction: string; requiredEvidence: unknown }> };

/** 主人（全新账号）建单、选山野照护示例店、确认协议；宠托师 C 接单。返回已接单订单和任务。 */
export async function createAcceptedOrder(owner: Page, sitter: Page, label: string): Promise<AcceptedOrder> {
  await owner.goto("/login");
  await owner.getByLabel("手机号", { exact: true }).fill(`135${String(Date.now()).slice(-8)}`);
  await owner.getByLabel("验证码", { exact: true }).fill("246810");
  await owner.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(owner).not.toHaveURL(/\/login(\?|$)/);
  await sitter.goto("/login");
  await json(await sitter.request.post("/api/auth/demo", { data: { demoKey: "C" } }), "登录 C");

  const pet = (await json<{ pet: { id: string; name: string } }>(await owner.request.post("/api/pets", { data: { name: `${label}${Date.now()}`, species: "猫", profile: { personality: "怕生", feeding: { foodBrand: "示例猫粮", amountG: 40 } } } }), "创建宠物")).pet;
  const conversationId = (await json<{ conversation: { conversationId: string } }>(await owner.request.post("/api/conversations", { data: {} }), "创建会话")).conversation.conversationId;
  await json(await owner.request.post(`/api/conversations/${conversationId}/messages`, { data: { messageId: `${label}-${Date.now()}`, message: `请为${pet.name}安排猫咪上门照护，2030-01-02 09:00开始，服务60分钟，预算80元，在海淀区。` } }), "发需求");
  const orderId = (await json<{ order: { id: string } }>(await owner.request.post("/api/orders/from-conversation", { data: { conversationId, petId: pet.id } }), "创建订单")).order.id;
  await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: {
    serviceType: "PET_HOME_VISIT", preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8000,
    vaccinationStatus: "主人已提供疫苗记录", waterType: "瓶装饮用水", suppliesLocation: "客厅收纳柜", emergencyPlan: "异常联系主人；失联时联系平台人工",
    cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费", foodBrand: "示例猫粮", feedingAmountG: 40,
  } } }), "补齐资料");
  const candidates = await json<{ candidates: Array<{ providerId: string; providerName: string }> }>(await owner.request.get(`/api/orders/${orderId}/candidates`), "候选");
  const candidate = candidates.candidates.find((item) => item.providerName === "山野照护示例店");
  expect(candidate).toBeTruthy();
  await json(await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidate!.providerId } }), "选宠托师");
  const proposed = await json<{ order: { contractReview: { current: { contractId: string; contractHash: string }; quoteCents: number } } }>(await owner.request.get(`/api/orders/${orderId}`), "读协议");
  const consent = { contractId: proposed.order.contractReview.current.contractId, contractHash: proposed.order.contractReview.current.contractHash, quoteCents: proposed.order.contractReview.quoteCents, acceptQuote: true, acceptCancellationTerms: true };
  await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", ...consent } }), "主人确认");
  const accepted = await json<{ visit: { id: string }; tasks: AcceptedOrder["tasks"] }>(await sitter.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent }), "宠托师接单");
  return { orderId, petName: pet.name, visitId: accepted.visit.id, tasks: accepted.tasks };
}

export async function newPhones(browser: Browser) {
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  return { ownerContext, sitterContext, owner: await ownerContext.newPage(), sitter: await sitterContext.newPage() };
}

/** 订单已经建好、协议草案已生成：主人选山野照护示例店并确认协议，宠托师 C 接单。返回任务（用于校验任务落库）。 */
export async function createAcceptedOrderFromPage(owner: Page, sitter: Page, orderId: string): Promise<{ visitId: string; tasks: AcceptedOrder["tasks"] }> {
  await sitter.goto("/login");
  await json(await sitter.request.post("/api/auth/demo", { data: { demoKey: "C" } }), "登录 C");
  await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: {
    serviceType: "PET_HOME_VISIT", preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8000,
    vaccinationStatus: "主人已提供疫苗记录", waterType: "瓶装饮用水", suppliesLocation: "客厅收纳柜", emergencyPlan: "异常联系主人；失联时联系平台人工",
    cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费",
  } } }), "补齐资料");
  const candidates = await json<{ candidates: Array<{ providerId: string; providerName: string }> }>(await owner.request.get(`/api/orders/${orderId}/candidates`), "候选");
  const candidate = candidates.candidates.find((item) => item.providerName === "山野照护示例店");
  expect(candidate, "山野照护示例店要接得了狗（种子里 C 的适用宠物含狗）").toBeTruthy();
  await json(await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidate!.providerId } }), "选宠托师");
  const proposed = await json<{ order: { contractReview: { current: { contractId: string; contractHash: string }; quoteCents: number } } }>(await owner.request.get(`/api/orders/${orderId}`), "读协议");
  const consent = { contractId: proposed.order.contractReview.current.contractId, contractHash: proposed.order.contractReview.current.contractHash, quoteCents: proposed.order.contractReview.quoteCents, acceptQuote: true, acceptCancellationTerms: true };
  await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", ...consent } }), "主人确认");
  const accepted = await json<{ visit: { id: string }; tasks: AcceptedOrder["tasks"] }>(await sitter.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent }), "宠托师接单");
  return { visitId: accepted.visit.id, tasks: accepted.tasks };
}
