import { test, expect } from "@playwright/test";
import { json } from "./support/mobile-order";

/** 协议页缺项时用点选补全：时间、时长、预算、服务区域，不用手填；清单说明还差什么。 */
test("协议页：缺时间和预算 → 点选补全并保存，待办清单随之减少", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`139${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    const pet = (await json<{ pet: { id: string } }>(await page.request.post("/api/pets", { data: { name: `点选狗${Date.now()}`, species: "狗", profile: { personality: "亲人" } } }), "建档")).pet;
    const cid = (await json<{ conversation: { conversationId: string } }>(await page.request.post("/api/conversations", { data: {} }), "会话")).conversation.conversationId;
    await json(await page.request.post(`/api/conversations/${cid}/messages`, { data: { messageId: `chips-${Date.now()}`, message: "请帮我遛狗，在海淀区" } }), "发需求（没说时间和预算）");
    const orderId = (await json<{ order: { id: string; status: string } }>(await page.request.post("/api/orders/from-conversation", { data: { conversationId: cid, petId: pet.id } }), "建单")).order.id;

    await page.goto("/pet-world.html");
    await page.evaluate((id) => { (window as unknown as { navigateTo: (name: string) => void }).navigateTo("agreement"); void id; }, orderId);
    const blockers = page.getByTestId("blockers");
    await expect(blockers).toContainText("还不能确认", { timeout: 30_000 });
    // 待办清单里每项都有“去填”：点预算那项直接跳到表单里的预算输入框
    await blockers.getByTestId("goto-budgetYuan").click();
    await expect(page.locator('#owner-details-form [name="budgetYuan"]')).toBeFocused();
    // 点选：时间、时长、预算、疫苗/应急方案
    await page.getByTestId("chips-startLocal").getByRole("button").first().click();
    await expect(page.locator('#owner-details-form [name="startLocal"]')).not.toHaveValue("");
    await page.getByTestId("chips-durationMin").getByRole("button", { name: "1小时" }).click();
    await expect(page.locator('#owner-details-form [name="durationMin"]')).toHaveValue("60");
    await page.getByTestId("chips-budgetYuan").getByRole("button", { name: "80元" }).click();
    await expect(page.locator('#owner-details-form [name="budgetYuan"]')).toHaveValue("80");
    await page.getByTestId("chips-emergencyPlan").getByRole("button").first().click();
    await page.locator('#owner-details-form select[name="vaccinationStatus"]').selectOption({ index: 1 });
    await page.locator('#owner-details-form select[name="cancellationTerms"]').selectOption({ index: 1 });
    await page.getByRole("button", { name: "保存资料并生成新方案" }).click();
    // 保存后：服务方候选出现（订单进入“待确认方案”），时间/预算不再是待办
    // 缺资料时也会预览服务方（按钮是“先补资料”）；保存成功后按钮变成“选择”
    await expect(page.getByTestId("sitter-select").first()).toHaveText(/选择|已选/, { timeout: 60_000 });
    // 保存结果就近显示在表单下方（不用滚到页面顶部看错误）
    await expect(page.getByTestId("details-note")).toContainText("已保存");
    const order = (await json<{ order: { status: string; contractReview: { details: { budgetCents?: number; preferredStart?: string } } } }>(await page.request.get(`/api/orders/${orderId}`), "读订单")).order;
    expect(order.status).toBe("PLAN_REVIEW");
    expect(order.contractReview.details.budgetCents).toBe(8000);
    expect(order.contractReview.details.preferredStart).toMatch(/T0[89]:00:00\+08:00|T1[49]:00:00\+08:00/);
  } finally {
    await context.close();
  }
});
