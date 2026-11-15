import { test, expect } from "@playwright/test";

/** 建单 + AI 规划是同步等待的：流式接口要先后推送“正在做什么”，最后给出订单；先发需求后确认宠物时，需求自动绑定到对应的宠物。 */
test("先发需求、后确认两只狗：自动绑定；建单流式推送规划进度", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`136${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    const api = page.request;
    const data = async <T>(response: Awaited<ReturnType<typeof api.get>>): Promise<T> => { expect(response.ok(), await response.text()).toBe(true); return (await response.json()).data as T; };
    const cid = (await data<{ conversation: { conversationId: string } }>(await api.post("/api/conversations", { data: {} }))).conversation.conversationId;
    const say = async (message: string) => { const r = await api.post(`/api/conversations/${cid}/messages/stream`, { data: { messageId: `m-${Math.random()}`, message } }); expect(r.ok()).toBe(true); await r.text(); };
    await say("斑点是黑白斑点的狗，3岁，亲人；黑色是黑色的狗，2岁，怕生");
    await say("帮我喂狗，明天上午9点到10点，在海淀区，预算80元");   // 此时两只狗还没确认
    let conv = (await data<{ conversation: { petDrafts: Array<{ draftId: string; revision: number }> } }>(await api.get(`/api/conversations/${cid}`))).conversation;
    expect(conv.petDrafts).toHaveLength(2);
    for (const draft of conv.petDrafts) await data(await api.post(`/api/conversations/${cid}/confirm-pet`, { data: { draftId: draft.draftId, draftRevision: draft.revision } }));
    conv = (await data<{ conversation: { petDrafts: never[]; requestDraft: { known: { petId?: string; petIds?: string[] }; missingRequired: string[] } } }>(await api.get(`/api/conversations/${cid}`))).conversation as never;
    const request = (conv as unknown as { requestDraft: { known: { petId?: string; petIds?: string[] }; missingRequired: string[] } }).requestDraft;
    expect(request.known.petIds).toHaveLength(2);
    expect(request.missingRequired).not.toContain("petId");
    const address = (await data<{ address: { id: string } }>(await api.post("/api/addresses", { data: { label: "家", country: "中国", province: "北京市", city: "北京市", district: "海淀区", detail: "中关村大街1号", isDefault: true } }))).address;
    await data(await api.post(`/api/conversations/${cid}/location`, { data: { addressId: address.id } }));

    const stream = await api.post("/api/orders/from-conversation/stream", { data: { conversationId: cid } });
    expect(stream.ok()).toBe(true);
    const events = (await stream.text()).split("\n\n").flatMap((part) => part.startsWith("data: ") ? [JSON.parse(part.slice(6)) as { type: string; message?: string; data?: { order: { id: string; status: string } } }] : []);
    const statuses = events.filter((event) => event.type === "status").map((event) => event.message);
    expect(statuses.length).toBeGreaterThanOrEqual(2);
    expect(statuses).toContain("订单已建立，AI 开始规划");
    const done = events.find((event) => event.type === "done");
    expect(done?.data?.order.status).toBe("PLAN_REVIEW");
    expect(events.at(-1)?.type).toBe("done");
  } finally {
    await context.close();
  }
});
