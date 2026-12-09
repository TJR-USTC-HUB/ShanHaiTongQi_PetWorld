import { test, expect, type APIResponse } from "@playwright/test";
import { createAcceptedOrderFromPage } from "./support/mobile-order";

async function json<T>(response: APIResponse, label: string): Promise<T> {
  if (!response.ok()) throw new Error(`${label}: ${response.status()} ${await response.text()}`);
  return (await response.json() as { data: T }).data;
}

/**
 * P8：主人有两只狗（斑点亲人、黑色怕生），只发布一次“帮我喂狗”。
 * AI 识别到两只狗，在同一份规划里分别给出 喂狗1（斑点）、喂狗2（黑色，怕生特化：保持距离），最后返回。
 * 不是分别发布两次、规划两次。
 */
test("P8：一次发布“喂狗”，一份规划里分别规划两只狗，怕生的那只特化", async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await context.newPage();
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sitter = await sitterContext.newPage();
  try {
    await owner.goto("/login");
    await owner.getByLabel("手机号", { exact: true }).fill(`131${String(Date.now()).slice(-8)}`);
    await owner.getByLabel("验证码", { exact: true }).fill("246810");
    await owner.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(owner).not.toHaveURL(/\/login(\?|$)/);

    // —— 1. 宠物卡：对话里登记两只狗 ——
    await owner.goto("/pet-world.html");
    await owner.getByRole("button", { name: "发个需求" }).first().click();
    await owner.locator("#chat-input").fill("我有两只狗：斑点是黑白斑点的狗，3岁，亲人，爱玩；黑色是黑色的狗，2岁，怕生。");
    await owner.getByRole("button", { name: "发送" }).click();
    const cards = owner.getByTestId("pet-draft-trigger");
    await expect(cards).toHaveCount(2, { timeout: 60_000 });
    const dialog = owner.getByRole("dialog", { name: "宠物档案草稿详情" });
    await cards.filter({ hasText: "斑点" }).click();
    await expect(dialog).toContainText("亲人");
    await dialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
    await expect(cards).toHaveCount(1, { timeout: 30_000 });
    await cards.filter({ hasText: "黑色" }).click();
    await expect(dialog).toContainText("怕生");
    await dialog.getByRole("button", { name: "确认并保存这只宠物", exact: true }).click();
    await expect(cards).toHaveCount(0, { timeout: 30_000 });

    // —— 2. 只发布一次“帮我喂狗”：AI 识别到两只狗，列为照护对象 ——
    await owner.locator("#chat-input").fill("帮我喂狗，明天上午9点到10点，在海淀区，预算80元");
    await owner.getByRole("button", { name: "发送" }).click();
    const request = owner.locator("section.scrap-card").filter({ hasText: "需求草稿" });
    await expect(request).toContainText("照护对象：斑点、黑色（共 2 只，一份规划）", { timeout: 60_000 });
    await request.getByRole("button", { name: "确认需求并建单" }).click();

    // —— 3. 一份规划里，每只狗一组任务 ——
    const main = owner.locator("#main-content");
    await expect(main).toContainText("一页小小的约定", { timeout: 60_000 });
    await owner.locator('select[name="vaccinationStatus"]').selectOption("已接种，日期待核对");
    await owner.locator('select[name="waterType"]').selectOption("过滤水");
    await owner.locator('textarea[name="suppliesLocation"]').fill("玄关鞋柜上层");
    await owner.locator('textarea[name="emergencyPlan"]').fill("异常联系主人；失联时联系平台人工");
    await owner.locator('select[name="cancellationTerms"]').selectOption({ index: 1 });
    await owner.getByRole("button", { name: "保存资料并生成新方案" }).click();
    const groups = main.getByTestId("pet-group");
    await expect(groups).toHaveCount(2, { timeout: 60_000 });
    await expect(groups.nth(0)).toContainText("第 1 只 · 斑点");
    await expect(groups.nth(1)).toContainText("第 2 只 · 黑色");
    await expect(groups.nth(1)).toContainText("怕生，保持距离");
    await expect(groups.nth(0)).not.toContainText("保持距离");
    for (const title of ["喂狗1（斑点）", "喂狗2（黑色）", "观察2（黑色）"]) await expect(main).toContainText(title);

    // 确认过的宠物档案、服务地址并入规划的“基础信息”
    const basics = main.getByTestId("agreement-basics");
    await expect(basics.getByTestId("basics-pet")).toHaveCount(2);
    await expect(basics).toContainText("性格：怕生");
    await expect(basics.getByTestId("basics-address")).toContainText("服务地址：");
    // 会话里只留对话、规划、进度、结果：草稿卡和地址卡都已退出
    await owner.evaluate(() => (window as unknown as { navigateTo: (page: string) => void }).navigateTo("publish"));
    await expect(owner.getByTestId("chat-plan-card")).toContainText("斑点、黑色");
    await expect(owner.getByTestId("pet-draft-trigger")).toHaveCount(0);
    await expect(owner.locator("section.scrap-card").filter({ hasText: "需求草稿" })).toHaveCount(0);
    await expect(owner.getByTestId("mini-address-pill")).toHaveCount(0);
    await expect(owner.getByTestId("chat-progress-card")).toHaveCount(0);

    // 一次发布 = 一个订单、一份协议：任务按对象区分，怕生的黑色特化
    const orders = (await json<{ orders: Array<{ id: string }> }>(await owner.request.get("/api/orders"), "订单列表")).orders;
    expect(orders).toHaveLength(1);
    const order = (await json<{ order: { contractReview: { current: { plan: { tasks: Array<{ title: string; instruction: string; subject?: { name: string } }>; pets?: Array<{ name: string; highlights?: string[] }> } } } } }>(await owner.request.get(`/api/orders/${orders[0].id}`), "读协议")).order;
    const plan = order.contractReview.current.plan;
    expect(plan.tasks.map((task) => task.title)).toEqual(["到场签到", "喂狗1（斑点）", "换水1（斑点）", "观察1（斑点）", "喂狗2（黑色）", "换水2（黑色）", "观察2（黑色）", "终检并签退"]);
    const byTitle = (title: string) => plan.tasks.find((task) => task.title === title)!;
    expect(byTitle("喂狗2（黑色）").instruction).toContain("保持距离");
    expect(byTitle("观察2（黑色）").instruction).toContain("不强行抱起");
    expect(byTitle("喂狗1（斑点）").instruction).not.toContain("保持距离");
    expect(byTitle("观察1（斑点）").instruction).not.toContain("不强行抱起");
    expect(plan.pets?.map((pet) => pet.name)).toEqual(["斑点", "黑色"]);

    // —— 4. 往下走：选宠托师、确认协议、接单后任务也按狗分开生成 ——
    const accepted = await createAcceptedOrderFromPage(owner, sitter, orders[0].id);
    expect(accepted.tasks.map((task) => task.title)).toEqual(plan.tasks.map((task) => task.title));
    await owner.reload();
    await owner.evaluate(() => (window as unknown as { navigateTo: (page: string) => void }).navigateTo("publish"));
    await expect(owner.getByTestId("chat-progress-card")).toContainText("进度", { timeout: 30_000 });
    // 点开进度卡：在「订单详情 → 任务与材料」里任务按狗分组（第 1 只 · 斑点、第 2 只 · 黑色）
    await owner.getByTestId("chat-progress-card").click();
    await expect(owner.getByTestId("owner-order-progress")).toBeVisible({ timeout: 30_000 });
    await owner.getByRole("button", { name: "订单详情 ›" }).click();
    await owner.getByRole("tab", { name: "任务与材料" }).click();
    const lineGroups = owner.locator("#main-content").getByTestId("task-group");
    await expect(lineGroups).toHaveCount(2, { timeout: 30_000 });
    await expect(lineGroups.nth(0)).toContainText("第 1 只 · 斑点");
    await expect(lineGroups.nth(1)).toContainText("第 2 只 · 黑色");
    expect(new Set(accepted.tasks.filter((task) => task.code === "FEED").map((task) => task.id)).size).toBe(2);
  } finally {
    await context.close();
    await sitterContext.close();
  }
});
