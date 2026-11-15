import { expect, test, type APIResponse } from "@playwright/test";

async function json<T>(response: APIResponse, label: string): Promise<T> {
  if (!response.ok()) throw new Error(`${label}: ${response.status()} ${await response.text()}`);
  return (await response.json() as { data: T }).data;
}

/** 非北京、非中国的地址也能下单：坐标来自所选地区（或定位），区名不在收录列表里也不会被拦下；没有当地宠托师时候选为空。 */
for (const place of [
  { name: "上海浦东", address: { label: "家", country: "中国", province: "上海市", city: "上海市", district: "浦东新区", detail: "世纪大道 100 号 8 层 801" }, district: "浦东新区" },
  { name: "日本东京", address: { label: "家", country: "日本", city: "东京", district: "涩谷区", detail: "道玄坂 1-2-3 4 楼" }, district: "涩谷区" },
]) {
  test(`${place.name}的地址可以选用并下单`, async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`133${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);

    const saved = (await json<{ address: { id: string; latitude: number; longitude: number; locationSource: string } }>(await page.request.post("/api/addresses", { data: place.address }), "保存地址")).address;
    expect(saved.locationSource).toBe("ESTIMATE"); expect(Number.isFinite(saved.latitude)).toBe(true);
    // 找不到位置的地区会被拒绝，而不是悄悄保存成没有坐标的地址
    expect((await page.request.post("/api/addresses", { data: { ...place.address, country: "火星", province: undefined, city: "奥林帕斯" } })).status()).toBe(409);

    const pet = (await json<{ pet: { id: string; name: string } }>(await page.request.post("/api/pets", { data: { name: `异地猫${Date.now()}`, species: "猫", profile: {} } }), "宠物")).pet;
    const conversationId = (await json<{ conversation: { conversationId: string } }>(await page.request.post("/api/conversations", { data: {} }), "会话")).conversation.conversationId;
    await json(await page.request.post(`/api/conversations/${conversationId}/messages`, { data: { messageId: `world-${Date.now()}`, message: `请为${pet.name}安排猫咪上门照护，2030-01-02 09:00开始，服务60分钟，预算80元。` } }), "发需求");
    await json(await page.request.post(`/api/conversations/${conversationId}/location`, { data: { addressId: saved.id } }), "选用地址");
    const order = (await json<{ order: { id: string; district: string } }>(await page.request.post("/api/orders/from-conversation", { data: { conversationId, petId: pet.id } }), "建单")).order;
    expect(order.district).toBe(place.district);
    // 北京的两位宠托师（A、B）服务半径几公里，够不着异地；全能宠托师（山野照护示例店）任何地区都能接
    const candidates = await json<{ candidates: Array<{ providerName: string }> }>(await page.request.get(`/api/orders/${order.id}/candidates`), "候选");
    expect(candidates.candidates.map((item) => item.providerName)).toEqual(["山野照护示例店"]);
  });
}
