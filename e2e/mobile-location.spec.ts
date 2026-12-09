import { expect, test, type Page } from "@playwright/test";

async function loginFreshOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`134${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(\?|$)/);
}

/** 手机端“使用当前位置”：安全上下文里按定位找到北京的区（不只海淀、朝阳），区外给出明确提示。 */
test("使用当前位置：定位在密云 → 生成密云区地址并用于本次需求", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["geolocation"], geolocation: { latitude: 40.37, longitude: 116.84 } });
  const page = await context.newPage();
  try {
    await loginFreshOwner(page);
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.getByTestId("mini-address-pill").click();
    const dialog = page.getByRole("dialog", { name: "本次服务地址" });
    await expect(dialog).toBeVisible();
    // 新增地址的区下拉覆盖全部 16 个区（无已保存地址时默认展开）
    await expect(dialog.locator('select[name="district"] option')).toHaveCount(16);
    await expect(dialog.locator('select[name="district"]')).toContainText("延庆区");
    await dialog.getByRole("button", { name: "使用当前位置" }).click();
    // 地址一经确认就从会话里退出（并入规划的基础信息），会话里不再留地址卡
    await expect.poll(async () => ((await (await page.request.get("/api/addresses")).json()).data.addresses as unknown[]).length, { timeout: 30_000 }).toBe(1);
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("mini-address-pill")).toHaveCount(0, { timeout: 30_000 });
    const addresses = (await (await page.request.get("/api/addresses")).json()).data.addresses as Array<{ district: string; detail: string }>;
    expect(addresses).toEqual([expect.objectContaining({ district: "密云区", detail: "当前位置（浏览器定位）" })]);
  } finally {
    await context.close();
  }
});

test("使用当前位置：定位在上海 → 直接保存为上海市地址（不再只认北京）", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["geolocation"], geolocation: { latitude: 31.23, longitude: 121.47 } });
  const page = await context.newPage();
  try {
    await loginFreshOwner(page);
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.getByTestId("mini-address-pill").click();
    const dialog = page.getByRole("dialog", { name: "本次服务地址" });
    await dialog.getByRole("button", { name: "使用当前位置" }).click();
    // 先等地址真的保存并选定（弹窗与胶囊退出），再读接口
    await expect.poll(async () => ((await (await page.request.get("/api/addresses")).json()).data.addresses as unknown[]).length, { timeout: 30_000 }).toBe(1);
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("mini-address-pill")).toHaveCount(0, { timeout: 30_000 });
    const [address] = (await (await page.request.get("/api/addresses")).json()).data.addresses as Array<{ country: string; province: string; city: string; latitude: number; locationSource: string }>;
    expect(address).toMatchObject({ country: "中国", province: "上海市", city: "上海市", locationSource: "DEVICE" });
    expect(address.latitude).toBeCloseTo(31.23, 1);
  } finally {
    await context.close();
  }
});

test("使用当前位置：定位在国外（东京）→ 保留坐标，确认国家并填写城市后保存", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["geolocation"], geolocation: { latitude: 35.68, longitude: 139.69 } });
  const page = await context.newPage();
  try {
    await loginFreshOwner(page);
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.getByTestId("mini-address-pill").click();
    const dialog = page.getByRole("dialog", { name: "本次服务地址" });
    await dialog.getByRole("button", { name: "使用当前位置" }).click();
    await expect(dialog).toContainText("定位在「日本」附近");
    await expect(dialog).toContainText("已取得定位坐标");
    await expect(dialog.locator('select[name="country"]')).toHaveValue("日本");
    await dialog.locator('input[name="city"]').fill("东京");
    await dialog.locator('textarea[name="detail"]').fill("涩谷区道玄坂 1-2-3 4 楼");
    await dialog.getByRole("button", { name: "保存地址" }).click();
    await expect(dialog.locator("#owner-address")).toContainText("日本东京", { timeout: 30_000 });
    const [address] = (await (await page.request.get("/api/addresses")).json()).data.addresses as Array<{ country: string; city: string; latitude: number; longitude: number; locationSource: string }>;
    expect(address).toMatchObject({ country: "日本", city: "东京", locationSource: "DEVICE" });
    expect(address.longitude).toBeCloseTo(139.69, 1);
  } finally {
    await context.close();
  }
});

test("新增地址：国家、省、市联动，可选美国等任意国家，列表覆盖全球", async ({ page }) => {
  await loginFreshOwner(page);
  await page.goto("/pet-world.html");
  await page.getByRole("button", { name: "发个需求" }).first().click();
  await page.getByTestId("mini-address-pill").click();
  const dialog = page.getByRole("dialog", { name: "本次服务地址" });
  await expect(dialog).toBeVisible();
  expect(await dialog.locator('select[name="country"] option').count()).toBeGreaterThan(180);
  await expect(dialog.locator('select[name="province"] option')).toHaveCount(34);
  await dialog.locator('select[name="province"]').selectOption("广东省");
  await expect(dialog.locator('select[name="city"]')).toContainText("深圳市");
  await dialog.locator('select[name="city"]').selectOption("深圳市");
  await dialog.locator('input[name="district"]').fill("南山区");
  await dialog.locator('textarea[name="detail"]').fill("科技园南区 1 栋 2 单元 303");
  await dialog.getByRole("button", { name: "保存地址" }).click();
  await expect(dialog.locator("#owner-address")).toContainText("深圳市南山区", { timeout: 30_000 });
  await dialog.getByText("新增常用地址").click();
  await dialog.locator('select[name="country"]').selectOption("美国");
  await dialog.locator('input[name="province"]').fill("California");
  await dialog.locator('input[name="city"]').fill("San Francisco");
  await dialog.locator('textarea[name="detail"]').fill("1 Market Street Suite 200");
  await dialog.getByRole("button", { name: "保存地址" }).click();
  await expect(dialog.locator("#owner-address")).toContainText("美国San Francisco", { timeout: 30_000 });
  const addresses = (await (await page.request.get("/api/addresses")).json()).data.addresses as Array<{ country: string; city: string; locationSource: string }>;
  expect(addresses.map((item) => `${item.country}/${item.city}/${item.locationSource}`).sort()).toEqual(["中国/深圳市/ESTIMATE", "美国/San Francisco/ESTIMATE"]);
});
