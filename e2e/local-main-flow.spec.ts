import { test, expect, type Page } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

async function newOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`139${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/assistant$/);
}

test("真实界面完成建档、补充资料、后端报价和同版本双方确认", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const providerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const provider = await providerContext.newPage();
  try {
    await newOwner(owner);
    await owner.goto("/assistant");
    const composer = owner.getByPlaceholder("说说宠物和这次照护需求");
    await composer.fill("我有两只猫：小雪是白色猫，怕生；小墨是黑色猫，亲人。");
    await owner.getByRole("button", { name: "发送", exact: true }).click();
    await expect(owner.getByRole("button", { name: "确认这只宠物", exact: true })).toHaveCount(2);
    await owner.getByRole("button", { name: "确认这只宠物", exact: true }).first().click();
    await expect(owner.getByRole("button", { name: "确认这只宠物", exact: true })).toHaveCount(1);
    await owner.getByRole("button", { name: "确认这只宠物", exact: true }).click();
    await expect(owner.getByRole("button", { name: "确认这只宠物", exact: true })).toHaveCount(0);

    await composer.fill("给小雪安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算80元。");
    await owner.getByRole("button", { name: "发送", exact: true }).click();
    const proposal = owner.locator("section.ui-card").filter({ has: owner.getByRole("heading", { name: "照护方案", exact: true }) });
    await expect(proposal).toContainText("待补充：服务地点");
    await proposal.getByRole("link", { name: /选择或更换服务地址/ }).click();
    await owner.getByRole("button", { name: "新增地址", exact: true }).click();
    const addressDetail = `测试路 ${Date.now().toString(36)} 室`;
    await owner.getByLabel("服务区域").selectOption("海淀区");
    await owner.getByLabel("详细地址").fill(addressDetail);
    await owner.getByRole("button", { name: "保存地址", exact: true }).click();
    await owner.locator(".address-book .ui-card").filter({ hasText: addressDetail }).getByRole("button", { name: "使用此地址" }).click();
    await expect(owner).toHaveURL(/\/assistant\?conversationId=/);
    await owner.getByRole("button", { name: "确认需求并建单", exact: true }).click();
    await expect(owner.getByRole("heading", { name: "补充本次照护资料" })).toBeVisible({ timeout: 30_000 });
    await owner.getByLabel("疫苗情况", { exact: true }).fill("主人已提供疫苗记录，服务方接单时核对");
    await owner.getByLabel("饮水类型", { exact: true }).fill("瓶装饮用水");
    await owner.getByLabel("用品位置", { exact: true }).fill("客厅指定收纳柜");
    await owner.getByLabel("应急方案", { exact: true }).fill("异常立即联系主人；主人失联时联系平台人工，按双方已确认授权处理");
    await owner.getByLabel("取消条款提案", { exact: true }).fill("服务开始前可申请取消，双方确认取消后不收取模拟服务费");
    await owner.getByLabel("食物品牌（可选）", { exact: true }).fill("示例成猫粮");
    await owner.getByLabel("每次喂食量（克，可选）", { exact: true }).fill("40");
    await owner.getByRole("button", { name: "保存资料并生成方案", exact: true }).click();
    await owner.getByRole("button", { name: "选择候选服务方", exact: true }).click();
    const merchant = owner.getByRole("radio", { name: /山野照护示例店/ });
    await expect(merchant).toHaveCount(1, { timeout: 30_000 });
    await merchant.check();
    await expect(owner.getByRole("button", { name: "选择此服务方", exact: true })).toBeEnabled();
    const selectionResponse = owner.waitForResponse((response) => response.request().method() === "POST" && /\/api\/orders\/[^/]+\/select-provider$/.test(new URL(response.url()).pathname));
    await owner.getByRole("button", { name: "选择此服务方", exact: true }).click();
    const selected = await selectionResponse;
    expect(selected.ok()).toBeTruthy();
    const orderId = (await selected.json()).data.order.id as string;
    const orderPath = `/orders/${encodeURIComponent(orderId)}`;
    await expect(owner).toHaveURL(/\/assistant\?conversationId=/);
    await expect(owner.getByText("主人预算：¥80.00", { exact: true })).toBeVisible();
    await expect(owner.getByText("服务方报价：¥30.00", { exact: true })).toBeVisible();
    const ownerConfirm = owner.getByRole("button", { name: "确认报价与照护方案", exact: true });
    await expect(ownerConfirm).toBeDisabled();
    await owner.getByLabel("我确认上述报价", { exact: true }).check();
    await owner.getByLabel("我同意上述取消条款", { exact: true }).check();
    await expect(ownerConfirm).toBeEnabled();
    await ownerConfirm.click();
    await expect(owner.getByText(/主人已确认，等待服务方确认，方案尚未生效/)).toBeVisible();

    await loginDemoViaForm(provider, "C");
    await expect(provider).toHaveURL(/\/assistant$/);
    await provider.goto(orderPath);
    await expect(provider.getByText(/本次投喂40g/)).toBeVisible();
    await expect(provider.getByText(/不强行抱起/).first()).toBeVisible();
    await provider.getByLabel("我确认上述报价", { exact: true }).check();
    await provider.getByLabel("我同意上述取消条款", { exact: true }).check();
    await provider.getByRole("button", { name: "确认条款并接单", exact: true }).click();
    await expect(provider.getByText("双方已确认，方案已生效", { exact: false })).toBeVisible();
    await expect(provider.getByRole("heading", { name: "任务线 · 上门照护", exact: true })).toHaveCount(1);
    await owner.goto(orderPath);
    await expect(owner.getByText("双方已确认，方案已生效", { exact: false })).toBeVisible();
    const result = await owner.request.get(`/api${orderPath}`);
    expect(result.ok()).toBeTruthy();
    const order = (await result.json()).data.order;
    expect(order.status).toBe("CONFIRMED");
    expect(order.contractReview.ownerConfirmed).toBe(true);
    expect(order.contractReview.providerConfirmed).toBe(true);
    expect(order.visitsV13).toHaveLength(1);
    expect(order.visitsV13[0].tasks).toHaveLength(6);
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await owner.getByRole("heading", { name: "报价与双方确认", exact: true }).scrollIntoViewIfNeeded();
    await owner.screenshot({ path: testInfo.outputPath("owner-confirmed.png") });
    await provider.getByRole("heading", { name: "任务线 · 上门照护", exact: true }).scrollIntoViewIfNeeded();
    await provider.screenshot({ path: testInfo.outputPath("provider-tasks.png") });
  } finally {
    await ownerContext.close();
    await providerContext.close();
  }
});
