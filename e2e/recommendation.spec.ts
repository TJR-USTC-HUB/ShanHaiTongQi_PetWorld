import { test, expect } from "@playwright/test";
import { json } from "./support/mobile-order";

/** 针对性推荐：猫的上门喂养 → 海淀猫咪专科（专科、便宜、近）排第一并带推荐理由，全能宠托师兜底；狗/外地 → 只有全能宠托师。 */
test("推荐：专科优先、全能兜底；专科够不着时只剩全能", async ({ browser }) => {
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
    async function candidatesFor(species: string, message: string) {
      const pet = (await json<{ pet: { id: string } }>(await api.post("/api/pets", { data: { name: `推荐${species}${Date.now()}`, species, profile: { personality: "亲人" } } }), "建档")).pet;
      const cid = (await json<{ conversation: { conversationId: string } }>(await api.post("/api/conversations", { data: { fresh: true } }), "会话")).conversation.conversationId;
      await json(await api.post(`/api/conversations/${cid}/messages`, { data: { messageId: `rec-${Date.now()}`, message } }), "发需求");
      const orderId = (await json<{ order: { id: string } }>(await api.post("/api/orders/from-conversation", { data: { conversationId: cid, petId: pet.id } }), "建单")).order.id;
      return (await json<{ candidates: Array<{ providerName: string; specialty: string; reason: string; quoteCents: number }> }>(await api.get(`/api/orders/${orderId}/candidates`), "候选")).candidates;
    }
    const cat = await candidatesFor("猫", "请帮我喂猫，明天上午9点到10点，在海淀区，预算80元");
    const names = cat.map((item) => item.providerName);
    const specialist = cat.find((item) => item.providerName === "海淀猫咪专科")!;
    const allRounder = cat.find((item) => item.providerName === "山野照护示例店")!;
    expect(specialist, "猫的订单应该推荐到专科").toBeTruthy(); expect(allRounder, "全能兜底").toBeTruthy();
    expect(specialist).toMatchObject({ specialty: "SPECIALIST" }); expect(specialist.reason).toContain("专科");
    expect(allRounder).toMatchObject({ specialty: "ALL" }); expect(allRounder.reason).toContain("全能");
    expect(names.indexOf("海淀猫咪专科")).toBeLessThan(names.indexOf("山野照护示例店"));   // 专科排在全能前面
    expect(cat.filter((item) => item.specialty === "SPECIALIST").every((item) => names.indexOf(item.providerName) < names.indexOf("山野照护示例店"))).toBe(true);
    expect(specialist.quoteCents).toBeLessThan(allRounder.quoteCents);   // 专科更便宜
    // 狗：猫咪专科接不了，只剩全能
    const dog = await candidatesFor("狗", "请帮我遛狗，明天上午9点到10点，在海淀区，预算80元");
    expect(dog.map((item) => item.providerName)).toContain("山野照护示例店");
    expect(dog.map((item) => item.providerName)).not.toContain("海淀猫咪专科");
  } finally {
    await context.close();
  }
});
