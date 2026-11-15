import { test, expect } from "@playwright/test";
import { json } from "./support/mobile-order";

/** 演示的宠托师（山野照护示例店，账号 C）是“全能”的：任何宠物、任何地区、三类服务的订单都能看到并接。 */
test("全能宠托师：外地 + 冷门物种 + 洗护/遛狗订单都能匹配到示例店", async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`138${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    const api = page.request;
    const address = (await json<{ address: { id: string } }>(await api.post("/api/addresses", { data: { label: "家", country: "中国", province: "上海市", city: "上海市", district: "浦东新区", detail: "世纪大道1号", isDefault: true, latitude: 31.2304, longitude: 121.5256, locationSource: "DEVICE" } }), "上海地址")).address;

    for (const item of [
      { species: "蛇", message: "请帮我喂蛇，明天上午9点到10点，在浦东新区，预算80元", serviceType: "PET_HOME_VISIT" },
      { species: "刺猬", message: "想给刺猬洗澡，明天上午9点到10点，在浦东新区，预算80元", serviceType: "PET_GROOMING" },
      { species: "狗", message: "帮我遛狗，明天上午9点到10点，在浦东新区，预算80元", serviceType: "DOG_WALKING" },
    ]) {
      const pet = (await json<{ pet: { id: string } }>(await api.post("/api/pets", { data: { name: `全能${item.species}${Date.now()}`, species: item.species, profile: { personality: "亲人" } } }), `建档${item.species}`)).pet;
      const cid = (await json<{ conversation: { conversationId: string } }>(await api.post("/api/conversations", { data: { fresh: true } }), "会话")).conversation.conversationId;
      await json(await api.post(`/api/conversations/${cid}/messages`, { data: { messageId: `ac-${Date.now()}`, message: item.message } }), `发需求${item.species}`);
      await json(await api.post(`/api/conversations/${cid}/location`, { data: { addressId: address.id } }), "选地址");
      const orderId = (await json<{ order: { id: string; serviceType: string } }>(await api.post("/api/orders/from-conversation", { data: { conversationId: cid, petId: pet.id } }), `建单${item.species}`)).order.id;
      const order = (await json<{ order: { serviceType: string } }>(await api.get(`/api/orders/${orderId}`), "读订单")).order;
      expect(order.serviceType).toBe(item.serviceType);
      await json(await api.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: { serviceType: item.serviceType, preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", budgetCents: 8000, vaccinationStatus: "主人已提供疫苗记录", emergencyPlan: "异常联系主人", cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费", waterType: "瓶装饮用水", suppliesLocation: "客厅" } } }), `补资料${item.species}`);
      const candidates = await json<{ candidates: Array<{ providerName: string; quoteCents: number | null }> }>(await api.get(`/api/orders/${orderId}/candidates`), `候选${item.species}`);
      const example = candidates.candidates.find((candidate) => candidate.providerName === "山野照护示例店");
      expect(example, `${item.species}（${item.serviceType}，上海浦东）应该能匹配到全能宠托师；候选：${JSON.stringify(candidates.candidates)}`).toBeTruthy();
      expect(example!.quoteCents).toBeGreaterThan(0);
    }
  } finally {
    await context.close();
  }
});
