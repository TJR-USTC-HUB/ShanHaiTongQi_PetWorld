import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

test("档案入口、真实摘要、多宠刷新与纪念选择保持隔离", async ({ page }) => {
  const suffix = randomUUID().slice(0, 7);
  expect(await page.request.post("/api/auth/demo", { data: { demoKey: "A" } })).toBeOK();
  const create = async (name: string, profile: object) => {
    const response = await page.request.post("/api/pets", { data: { name, species: "猫", birthApprox: "2022", profile } });
    expect(response).toBeOK();
    return (await response.json()).data.pet;
  };
  const first = await create(`档案甲-${suffix}`, { temperament: "慢热，需要安静适应", diet: "早晚各40克", dietaryTaboo: ["牛奶", "零食"], careReminders: ["进门先安静", "检查门窗"], weight: 4.5 });
  const second = await create(`档案乙-${suffix}`, {});
  const pageErrors: string[] = []; page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  const firstCard = page.getByTestId(`pet-card-${first.id}`);
  const secondCard = page.getByTestId(`pet-card-${second.id}`);
  await page.goto(`/mobile/archive?petId=${first.id}`);
  await expect(firstCard.getByRole("heading")).toHaveText(first.name);
  await page.locator("#app-nav").getByRole("button", { name: "我的", exact: true }).click();
  await page.locator("#app-nav").getByRole("button", { name: "档案", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/archive/);
  await expect(page).not.toHaveURL(/pocket/);
  await expect(page.getByRole("heading", { name: "毛孩子档案" })).toBeVisible();
  await expect(firstCard.locator("dl")).toContainText("牛奶；零食");
  await expect(firstCard.locator("dl")).toContainText("早晚各40克");
  await expect(firstCard).toContainText("2022年出生");
  await expect(firstCard).toContainText("4.5 kg");
  await firstCard.getByRole("button", { name: `查看${first.name}完整档案` }).click();
  await page.getByRole("button", { name: "手动修改", exact: true }).click();
  await expect(page.getByLabel("禁忌", { exact: true })).toHaveValue("牛奶；零食");
  await page.getByLabel("性格", { exact: true }).fill("亲人，但不强抱");
  await page.getByRole("button", { name: "保存档案", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("亲人，但不强抱");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await secondCard.getByRole("button", { name: `查看${second.name}完整档案` }).click();
  await expect(page.getByRole("dialog", { name: `${second.name}档案详情` })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.reload();
  await expect(secondCard.getByRole("heading")).toHaveText(second.name);
  await expect(secondCard.locator("dl")).toContainText("待补充");
  await expect(secondCard.locator("dl")).not.toContainText("没有特别禁忌");
  await expect(secondCard.getByRole("link", { name: "口袋陪伴" })).toHaveAttribute("href", `/mobile/pocket?petId=${second.id}`);
  await page.locator("#app-nav").getByRole("button", { name: "我的", exact: true }).click();
  await page.getByTestId("me-keepsake-entry").click();
  const dialog = page.getByRole("dialog", { name: "为谁点亮星海？" });
  await expect(dialog.getByRole("button", { name: "继续确认" })).toBeDisabled();
  await dialog.locator(`input[value="${second.id}"]`).check();
  await dialog.getByRole("button", { name: "关闭" }).click();
  const untouched = (await (await page.request.get(`/api/pets/${second.id}/pocket`)).json()).data;
  expect(untouched.twin?.mode).not.toBe("KEEPSAKE");
  await page.getByTestId("me-keepsake-entry").click();
  await dialog.locator(`input[value="${second.id}"]`).check();
  await dialog.getByRole("button", { name: "继续确认" }).click();
  await expect(page).toHaveURL(new RegExp(`/mobile/pocket/keepsake\\?petId=${second.id}`));
  await expect(page.getByRole("button", { name: "继续了解并确认" })).toBeVisible();
  expect((await (await page.request.get(`/api/pets/${second.id}/pocket`)).json()).data.twin?.mode).not.toBe("KEEPSAKE");
  await page.goto(`/mobile/archive?petId=${first.id}`);
  const firstName = firstCard.getByRole("heading");
  await expect(firstName).toHaveText(first.name);
  await page.evaluate(async () => { await document.fonts.load('24px "ZCOOL KuaiLe"', '奶糖档案'); await document.fonts.ready; });
  expect(await firstName.evaluate((element) => getComputedStyle(element).fontFamily)).toContain("ZCOOL KuaiLe");
  expect(await page.evaluate(() => document.fonts.check('24px "ZCOOL KuaiLe"', '奶糖档案'))).toBe(true);
  for (const width of [360, 390, 463]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  await page.screenshot({ path: test.info().outputPath("archive-approved.png") });
  expect(pageErrors).toEqual([]);
});

test("后台真实全局排序、页大小、筛选重置及五列表参数联调", async ({ page }) => {
  const db = new PrismaClient();
  const prefix = `分页验收-${randomUUID().slice(0, 6)}`;
  try {
    await db.user.createMany({ data: Array.from({ length: 25 }, (_, index) => ({ displayName: `${prefix}-${String(index).padStart(2, "0")}`, walletCents: 10000 + index })) });
    expect(await page.request.post("/api/admin/auth/login", { data: { username: process.env.ADMIN_BOOTSTRAP_USERNAME, password: process.env.ADMIN_BOOTSTRAP_PASSWORD } })).toBeOK();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/admin/users?q=${prefix}&pageSize=10&sortBy=walletCents&sortDir=asc`);
    await expect(page.locator(".admin-table tbody tr")).toHaveCount(10);
    await expect(page.locator(".admin-table tbody tr").first()).toContainText(`${prefix}-00`);
    await page.getByRole("button", { name: /演示余额/ }).click();
    await expect(page.locator(".admin-table tbody tr").first()).toContainText(`${prefix}-24`);
    const size = page.getByLabel("每页条数");
    await size.selectOption("50");
    await expect(page.locator(".admin-table tbody tr")).toHaveCount(25);
    await page.reload();
    await expect(size).toHaveValue("50");
    await expect(page.locator(".admin-table tbody tr").first()).toContainText(`${prefix}-24`);
    await page.getByText("更多筛选", { exact: false }).click();
    await page.getByLabel("宠物档案", { exact: true }).selectOption("yes");
    await page.getByRole("button", { name: "应用筛选" }).click();
    await expect(page.getByText("暂无符合条件的用户")).toBeVisible();
    await page.getByRole("button", { name: "重置筛选", exact: true }).click();
    await expect(page.locator(".admin-table tbody tr").first()).toBeVisible();
    for (const api of ["users", "pets", "orders", "reviews", "complaints"]) {
      const response = await page.request.get(`/api/admin/${api}?pageSize=10&sortBy=createdAt&sortDir=desc&from=2020-01-01&to=2030-12-31`);
      expect(response, api).toBeOK();
      const data = (await response.json()).data;
      expect(data.pageSize).toBe(10); expect(data.page).toBe(1); expect(data.total).toBeGreaterThanOrEqual(0);
      expect((await page.request.get(`/api/admin/${api}?pageSize=25`)).status()).toBe(400);
      expect((await page.request.get(`/api/admin/${api}?sortBy=notAColumn`)).status()).toBe(400);
    }
    await page.screenshot({ path: test.info().outputPath("admin-approved.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  } finally { await db.user.deleteMany({ where: { displayName: { startsWith: prefix } } }); await db.$disconnect(); }
});
