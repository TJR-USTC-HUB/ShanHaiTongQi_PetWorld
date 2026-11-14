import { test, expect, type Browser, type Page } from "@playwright/test";

const baseURL = "http://127.0.0.1:3000";
async function loginDemo(page: Page, key: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: `进入 ${key}`, exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
}
async function newContext(browser: Browser) { return browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }); }

test("E05/E06：A 提需求到评价，B 接单履约并回写时间线", async ({ browser }) => {
  const ownerContext = await newContext(browser); const providerContext = await newContext(browser);
  const owner = await ownerContext.newPage(); const provider = await providerContext.newPage();
  try {
    await loginDemo(owner, "A");
    const petsResponse = await owner.request.get("/api/pets");
    const petsBody = await petsResponse.json();
    const pet = (petsBody.data.pets as Array<{ id: string; slug: string; species: string }>).find((item) => item.slug === "naitang-demo");
    if (!pet) throw new Error("seed pet naitang-demo missing");
    const providersResponse = await owner.request.get("/api/providers?type=business");
    const providersBody = await providersResponse.json();
    const providerCard = (providersBody.data.providers as Array<{ id: string; businessName: string; hasBookingAccount: boolean }>).find((item) => item.businessName === "山野照护示例店" && item.hasBookingAccount);
    if (!providerCard) throw new Error("bound seed provider missing");

    await owner.goto(`/service/request/new?petId=${pet.id}`);
    await owner.getByRole("combobox", { name: "宠物" }).selectOption(pet.id);
    await owner.getByLabel("开始时间").fill("2030-01-01T10:00");
    await owner.getByLabel("服务区域").fill("海淀区");
    await owner.getByLabel("补充要求").fill("请按奶糖已确认的饮食习惯照护");
    await owner.getByRole("button", { name: "保存需求并生成方案" }).click();
    await expect(owner).toHaveURL(/\/service\/request\/[^/]+$/);
    await owner.getByRole("button", { name: "生成照护方案" }).click();
    await expect(owner.getByText("照护方案 v1")).toBeVisible();
    await expect(owner.getByText(/饮食习惯/)).toBeVisible();
    await expect(owner.getByRole("link", { name: /出处：.*饮食习惯/ })).toHaveAttribute("href", `/pet/${pet.id}/profile`);
    await owner.getByLabel("执行说明").first().fill("按奶糖已确认的饮食习惯执行，并记录实际情况");
    await owner.getByRole("button", { name: "逐条确认并保存版本" }).click();
    await expect(owner.getByText("主人已确认")).toBeVisible();
    await owner.getByRole("button", { name: "加载符合条件的照护者" }).click();
    await owner.getByLabel("照护者").selectOption(providerCard.id);
    await owner.getByRole("button", { name: "提交预约" }).click();
    await expect(owner).toHaveURL(/\/service\/booking\/[^/]+$/);
    const bookingId = new URL(owner.url()).pathname.split("/").pop();
    if (!bookingId) throw new Error("missing booking id");

    await loginDemo(provider, "C");
    await provider.goto(`/provider/bookings/${bookingId}`);
    await expect(provider.getByText("pending")).toBeVisible();
    await provider.getByRole("button", { name: "接受订单" }).click();
    await expect(provider.getByText("confirmed")).toBeVisible();
    await provider.getByRole("button", { name: "开始履约" }).click();
    await expect(provider.getByText("in_service")).toBeVisible();
    await provider.getByRole("button", { name: "签到" }).click();
    await provider.getByLabel("现场照片").setInputFiles({ name: "visit.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    await expect(provider.getByText("已上传 1 张现场照片")).toBeVisible();
    await provider.getByRole("checkbox").first().check();
    await provider.getByLabel("履约备注").fill("已按方案完成喂食并记录状态");
    await provider.getByRole("button", { name: "提交到访记录" }).click();
    await expect(provider.getByText("服务报告")).toBeVisible();
    await provider.getByRole("button", { name: "生成报告草稿" }).click();
    await expect(provider.getByLabel("报告摘要")).toHaveValue("已按方案完成喂食并记录状态");
    await provider.getByLabel("报告摘要").fill("已按方案完成喂食，照护者确认记录无误");
    await provider.getByRole("button", { name: "确认报告并完成订单" }).click();
    await expect(provider.getByText("报告已确认")).toBeVisible();

    await owner.goto(`/service/booking/${bookingId}`);
    await expect(owner.getByText("服务报告已确认")).toBeVisible();
    await owner.getByRole("link", { name: "查看报告" }).click();
    await expect(owner.getByText("服务报告")).toBeVisible();
    await owner.getByRole("button", { name: "提交评价" }).click();
    await expect(owner.getByText("评价已提交")).toBeVisible();
    await owner.goto(`/pet/${pet.id}/timeline`);
    const serviceEventLink = owner.locator(`a[href="/service/booking/${bookingId}"]`).first();
    await expect(serviceEventLink).toBeVisible();
    await serviceEventLink.click();
    await expect(owner).toHaveURL(new RegExp(`/service/booking/${bookingId}$`));
  } finally { await ownerContext.close(); await providerContext.close(); }
});
