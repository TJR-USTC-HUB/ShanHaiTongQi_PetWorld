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
