import { expect, test, type Page } from "@playwright/test";

type OrderFixture = {
  id: string; status: string; createdAt: string; pet: { id: string; name: string; species: string };
  visitsV13: object[]; eventsV13: object[]; reportsV13: object[]; contractReview: object | null;
};
async function fixture(page: Page, initialOrder: OrderFixture | null = null) {
  let order = initialOrder, unavailable = false;
  const writes: string[] = [], errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ data }) });
    if (route.request().method() !== "GET") writes.push(path);
    if (path === "/api/auth/me") return json({ user: { id: "companion-owner", displayName: "照护伙伴测试" } });
    if (path === "/api/auth/view-mode") return json({ mode: "owner" });
    if (path === "/api/pets") return json({ pets: [{ id: "pet-companion", name: "团子", species: "猫", profile: {} }] });
    if (path === "/api/addresses") return json({ addresses: [] });
    if (path === "/api/orders") return json({ orders: order ? [order] : [], pagination: { pageCount: 1 } });
    if (path === "/api/orders/companion-order") return unavailable ? json(null, 503) : json({ order });
    if (path.endsWith("/candidates")) return json({ candidates: [] });
    if (path.endsWith("/reports/details")) return json({ details: null });
    if (path === "/api/conversations") return json({ conversation: { conversationId: "companion-chat", petDrafts: [] }, messages: [] });
    return json(null);
  });
  await page.goto("/pet-world.html"); // Static shell avoids server login in this API-fixture test.
  await expect(page.locator("#main-content")).toContainText(order ? "团子的照护" : "还没有服务订单");
  return { setOrder(next: OrderFixture) { order = next; }, failReads() { unavailable = true; }, writes, errors };
}
const baseOrder = (): OrderFixture => ({
  id: "companion-order", status: "PROVIDER_PENDING", createdAt: "2026-11-16T01:00:00Z",
  pet: { id: "pet-companion", name: "团子", species: "猫" },
  contractReview: null, visitsV13: [], reportsV13: [], eventsV13: [],
});
const refresh = async (page: Page) => {
  await page.evaluate(() => {
    const win = window as unknown as {
      ownerRefreshCompanion: () => Promise<unknown>;
      __pwRefreshDone?: boolean;
      __pwRefreshError?: string;
    };
    win.__pwRefreshDone = false;
    win.__pwRefreshError = "";
    void Promise.resolve(win.ownerRefreshCompanion())
      .then(() => { win.__pwRefreshDone = true; })
      .catch((err) => { win.__pwRefreshError = String(err); win.__pwRefreshDone = true; });
  });
  await page.waitForFunction(() => (window as unknown as { __pwRefreshDone?: boolean }).__pwRefreshDone === true);
  const err = await page.evaluate(() => (window as unknown as { __pwRefreshError?: string }).__pwRefreshError || "");
  if (err) throw new Error(err);
};

test("伙伴：阿浪与小栖随接口事实同步，工单优先，切换不丢状态", async ({ page }) => {
  const order = baseOrder();
  const f = await fixture(page, order);
  const dock = page.locator("#pet-companion-dock");
  await expect(dock).toHaveAttribute("data-companion-type", "dog");
  await expect(dock).toHaveAttribute("data-state", "waiting");
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await page.getByRole("button", { name: "阿浪", exact: true }).click();
  await expect(dock).toHaveAttribute("data-state", "waiting");
  await expect(page.locator("#pet-svg-container > img")).toHaveAttribute("src", /04-waiting.webp/);
  const visit = { checkinAt: "2026-11-16T01:10:00Z", checkinState: "LOCATION_PLAUSIBLE", tasks: [] as object[] };
  order.status = "IN_PROGRESS"; order.visitsV13 = [visit]; f.setOrder(order); await refresh(page);
  await expect(dock).toHaveAttribute("data-state", "arrival");
  visit.tasks = [{ evidences: [{ evidenceRole: "BEFORE" }] }]; await refresh(page);
  await expect(dock).toHaveAttribute("data-state", "uploaded");
  visit.tasks = [{ fulfillmentState: "INSUFFICIENT", requiredEvidence: ["BEFORE", "AFTER"], evidences: [{ evidenceRole: "BEFORE" }], issues: [{ status: "OPEN" }] }];
  order.reportsV13 = [{ id: "report" }]; await refresh(page);
  await expect(dock).toHaveAttribute("data-state", "issue");
  await expect(page.locator("#pet-bubble-text")).toHaveText("还需补充：操作后照片");
  await page.screenshot({ path: "experiments/companion-alang-390.png" });
  await page.getByRole("button", { name: "小栖", exact: true }).click();
  await page.reload();
  await expect(dock).toHaveAttribute("data-companion-type", "cat");
  await expect(dock).toHaveAttribute("data-state", "issue");
  await expect(page.locator(".companion-prop img")).toHaveAttribute("src", /owner-alert-warning/);
  await page.locator("#pet-avatar-btn").click();
  await expect(dock).toHaveAttribute("data-state", "pat");
  await expect(dock).toHaveAttribute("data-state", "issue", { timeout: 4000 });
  visit.tasks = [{ fulfillmentState: "EVIDENCE_SUPPORTED", issues: [{ status: "RESOLVED" }] }]; await refresh(page);
  await expect(dock).toHaveAttribute("data-state", "report");
  await expect(page.locator("#pet-bubble-text")).not.toContainText("都做到了");
  await page.screenshot({ path: "experiments/companion-xiaoqi-390.png" });
  expect(f.writes).toEqual([]); expect(f.errors).toEqual([]);
});

test("伙伴：轻触自动恢复、长按展示安全记录、空态和失败可区分", async ({ page }) => {
  const order = baseOrder();
  order.eventsV13 = [{ id: "e1", eventType: "AGENT_REPORT_DRAFT_WRITTEN", createdAt: "2026-11-16T01:00:00Z", payload: { address: "不应显示的地址" } }];
  const f = await fixture(page, order);
  const avatar = page.locator("#pet-avatar-btn"), dock = page.locator("#pet-companion-dock");
  await avatar.click(); await expect(dock).toHaveAttribute("data-state", "pat");
  await expect(dock).toHaveAttribute("data-state", "waiting", { timeout: 4000 });
  await avatar.hover(); await page.mouse.down();
  await expect(page.locator("#companion-diary")).toBeVisible(); await page.mouse.up();
  await expect(page.locator("#companion-diary-list")).toContainText("照护助手已整理报告草案");
  await expect(page.locator("#companion-diary")).not.toContainText("不应显示的地址");
  f.failReads(); await page.getByRole("button", { name: "刷新记录" }).click();
  await expect(page.locator("#companion-diary-status")).toContainText("暂时未能读取");
  await page.keyboard.press("Escape"); await expect(dock).toHaveAttribute("data-state", "waiting");
  expect(f.writes).toEqual([]); expect(f.errors).toEqual([]);
});

test("伙伴：无订单不编造日记，对话输入时浮层收起且不挡导航", async ({ page }) => {
  const f = await fixture(page);
  await page.getByRole("button", { name: "本单记录 ↗" }).click();
  await expect(page.locator("#companion-diary-list")).toContainText("还没有关联订单");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  const avatar = await page.locator("#pet-avatar-btn").boundingBox();
  const nav = await page.locator("#app-nav").boundingBox();
  expect(avatar!.y + avatar!.height).toBeLessThan(nav!.y);
  await page.getByRole("button", { name: "发个需求", exact: true }).click();
  await expect(page.locator("#pet-companion-dock")).toBeHidden();
  await expect(page.locator("#companion-chat-status")).toBeVisible();
  await page.locator("#chat-input").focus();
  await expect(page.locator("#companion-chat-status")).toBeHidden();
  expect(f.writes).toEqual([]); expect(f.errors).toEqual([]);
});

test("伙伴：后台读取新状态，伙伴选择刷新后保留，减少动态效果生效", async ({ page }) => {
  await page.clock.install();
  const order = baseOrder();
  await fixture(page, order);
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await page.getByRole("button", { name: "阿浪", exact: true }).click();
  await page.reload();
  await expect(page.locator("#pet-companion-dock")).toHaveAttribute("data-companion-type", "dog");
  await expect(page.locator("#pet-companion-dock")).toHaveAttribute("data-state", "waiting");
  order.reportsV13 = [{ id: "report" }];
  await page.clock.fastForward(20100);
  await expect(page.locator("#pet-companion-dock")).toHaveAttribute("data-state", "report");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await page.locator("#pet-svg-container > img").evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await expect(page.locator("#pet-svg-container > img")).toHaveJSProperty("naturalWidth", 256);
});
