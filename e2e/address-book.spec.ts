import { expect, test } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

/** 地址簿在 2026-12 改版：我的页入口 → 常用上门地址；表单改为「地图选点 + 手选省市 + 门牌号」。 */

async function openAddressForm(page: import("@playwright/test").Page) {
  const heading = page.getByRole("heading", { name: /新增上门地址|编辑上门地址/ });
  const addButton = page.getByRole("button", { name: /新增上门地址/ });
  await expect(heading.or(addButton).first()).toBeVisible({ timeout: 15_000 });
  if (await addButton.count() && !(await heading.isVisible())) await addButton.first().click();
  await expect(heading).toBeVisible();
}

async function pickRegion(page: import("@playwright/test").Page, city: string, district: string) {
  const toggle = page.getByRole("button", { name: "手选省市" });
  if (await toggle.count()) await toggle.click();
  await page.getByLabel("省 / 直辖市").selectOption("北京市");
  await page.getByLabel("城市").selectOption(city);
  await page.getByLabel("区 / 县").selectOption(district);
}

test("主人从我的进入地址簿，保存后刷新可复用，编辑不丢失默认地址", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const before = `中关村路 18 号 2 单元 ${suffix} 室`;
  const after = `中关村路 18 号 3 单元 ${suffix} 室`;

  await page.goto("/me");
  await loginDemoViaForm(page, "A", { goto: false });
  // /me 现在 307 到 /mobile/me，地址入口在「我的」里
  await expect(page).toHaveURL(/\/mobile\/me(\?|$)/);
  await page.getByTestId("me-addresses-entry").click();
  await expect(page).toHaveURL(/\/addresses(?:\?|$)/);

  await openAddressForm(page);
  await pickRegion(page, "北京市", "海淀区");
  await page.getByLabel("门牌号 / 详细地址").fill(before);
  await page.getByLabel("设为默认上门地址").check();
  await page.getByRole("button", { name: /保存常用上门地址|保存并用于本次照护/ }).click();

  const card = page.locator("article").filter({ hasText: before });
  await expect(card).toBeVisible();
  await expect(card.getByText("默认", { exact: true })).toBeVisible();
  await expect(card).toContainText("北京市 海淀区");

  // 刷新后仍能读到（真落库，不是内存态）
  await page.reload();
  const reloaded = page.locator("article").filter({ hasText: before });
  await expect(reloaded).toBeVisible();
  await expect(reloaded.getByText("默认", { exact: true })).toBeVisible();

  // 编辑门牌后默认标记不能丢
  await reloaded.getByRole("button", { name: "编辑" }).click();
  await page.getByLabel("门牌号 / 详细地址").fill(after);
  await page.getByRole("button", { name: /保存常用上门地址|保存并用于本次照护/ }).click();
  const edited = page.locator("article").filter({ hasText: after });
  await expect(edited).toBeVisible();
  await expect(edited.getByText("默认", { exact: true })).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "experiments/address-book-390.png" });
});

test("选用保存的地址后返回对话，会话只留区级信息和不透明引用", async ({ page }) => {
  await page.goto("/login");
  await loginDemoViaForm(page, "ADMIN", { goto: false });
  await expect(page).toHaveURL(/\/mobile(\/home)?(?:\?|$)/);

  const created = await page.request.post("/api/conversations", { data: {} });
  expect(created.ok(), `会话接口状态 ${created.status()}`).toBe(true);
  const conversationId: string = (await created.json()).data.conversation.conversationId;

  await page.goto(`/addresses?conversationId=${encodeURIComponent(conversationId)}`);
  const detail = `测试街 9 号 ${Date.now().toString(36)} 室`;
  await openAddressForm(page);
  await pickRegion(page, "北京市", "朝阳区");
  await page.getByLabel("门牌号 / 详细地址").fill(detail);
  // 带 conversationId 时保存即用于本次照护，并直接回到对话
  await page.getByRole("button", { name: "保存并用于本次照护" }).click();

  await expect(page).toHaveURL(/\/mobile\/publish\?/);
  expect(new URL(page.url()).searchParams.get("conversationId")).toBe(conversationId);

  // 回到对话后必须真的接上这条会话，而不是被新开一条空会话
  await expect
    .poll(
      async () =>
        await page.evaluate(
          () => (window as unknown as { petWorldOwner?: { conversation?: { conversationId?: string } } }).petWorldOwner?.conversation?.conversationId ?? "",
        ),
      { timeout: 15000 },
    )
    .toBe(conversationId);

  const state = await page.request.get(`/api/conversations/${encodeURIComponent(conversationId)}`);
  expect(state.ok()).toBe(true);
  const payload = (await state.json()).data.conversation;
  expect(payload.context.known.district).toBe("朝阳区");
  expect(payload.context.known.serviceAddressRef).toMatch(/^address:/);
  // 详细门牌不进入模型上下文
  expect(JSON.stringify(payload)).not.toContain(detail);
});
