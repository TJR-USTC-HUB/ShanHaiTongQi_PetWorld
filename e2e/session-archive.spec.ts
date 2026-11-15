import { test, expect } from "@playwright/test";

/** 会话归档：主动结束的会话进入历史，不再是“当前会话”，下一个需求从新会话开始。 */
test("归档后的会话进入历史，当前会话不再是它", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`134${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    const api = page.request;
    const old = (await (await api.post("/api/conversations", { data: {} })).json()).data.conversation.conversationId as string;
    const stream = await api.post(`/api/conversations/${old}/messages/stream`, { data: { messageId: "m1", message: "我有一只猫，叫奶糖，白色，怕生" } });
    await stream.text();
    expect(((await (await api.get("/api/conversations")).json()).data.conversation.conversationId)).toBe(old);

    const archived = await api.post(`/api/conversations/${old}/archive`);
    expect((await archived.json()).data.archived).toBe(true);
    // 归档后没有“当前会话”；下一个需求会开新会话，里面没有旧的宠物草稿
    const current = (await (await api.get("/api/conversations")).json()).data.conversation as { conversationId: string; petDrafts: unknown[] } | null;
    expect(current?.conversationId).not.toBe(old);
    expect(current?.petDrafts ?? []).toHaveLength(0);
    const fresh = (await (await api.post("/api/conversations", { data: {} })).json()).data.conversation as { conversationId: string; petDrafts: unknown[] };
    expect(fresh.conversationId).not.toBe(old);
    expect(fresh.petDrafts).toHaveLength(0);
    const history = (await (await api.get("/api/me/history?mode=owner")).json()).data.sessions as Array<{ id: string; archived: boolean }>;
    expect(history.find((item) => item.id === old)?.archived).toBe(true);
    // 不能归档别人的会话
    const other = await browser.newContext(); const otherPage = await other.newPage();
    await otherPage.goto("/login");
    await otherPage.getByLabel("手机号", { exact: true }).fill(`133${String(Date.now()).slice(-8)}`);
    await otherPage.getByLabel("验证码", { exact: true }).fill("246810");
    await otherPage.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(otherPage).not.toHaveURL(/\/login(\?|$)/);
    expect((await (await otherPage.request.post(`/api/conversations/${fresh.conversationId}/archive`)).json()).data.archived).toBe(false);
    await other.close();
  } finally {
    await context.close();
  }
});
