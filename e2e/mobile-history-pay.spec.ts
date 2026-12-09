import { test, expect, type Page, type APIResponse } from "@playwright/test";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const point = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };

async function json<T>(response: APIResponse, label: string): Promise<T> {
  if (!response.ok()) throw new Error(`${label}: ${response.status()} ${await response.text()}`);
  return (await response.json() as { data: T }).data;
}
async function loginFreshOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`136${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
}
const navigate = (page: Page, target: string) => page.evaluate((name) => (window as unknown as { navigateTo: (page: string) => void }).navigateTo(name), target);

/**
 * 主人端：左上角历史会话（标题概括任务、右侧小字是时间）；确认方案后看到与宠托师同样的任务线（只读，没有提交类按钮）；
 * 验收后点击付款扣除演示余额，这次会话自动进入历史，下一个需求开启新会话。
 */
test("历史会话、只读任务进度、付款扣余额并归档、下一个需求开启新会话", async ({ browser }) => {
  test.setTimeout(180_000);
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const sitter = await sitterContext.newPage();
  try {
    await loginFreshOwner(owner);
    await sitter.goto("/login");
    await json(await sitter.request.post("/api/auth/demo", { data: { demoKey: "C" } }), "登录 C");

    // —— 准备：一只狗、一次需求、协议确认、宠托师接单（接口）——
    const pet = (await json<{ pet: { id: string; name: string } }>(await owner.request.post("/api/pets", { data: { name: `付款狗${Date.now()}`, species: "狗", profile: { personality: "怕生" } } }), "创建宠物")).pet;
    const conversationId = (await json<{ conversation: { conversationId: string } }>(await owner.request.post("/api/conversations", { data: {} }), "创建会话")).conversation.conversationId;
    await json(await owner.request.post(`/api/conversations/${conversationId}/messages`, { data: { messageId: `pay-${Date.now()}`, message: `请为${pet.name}安排狗狗上门照护，2030-01-02 09:00开始，服务60分钟，预算80元，在海淀区。` } }), "发需求");
    const orderId = (await json<{ order: { id: string } }>(await owner.request.post("/api/orders/from-conversation", { data: { conversationId, petId: pet.id } }), "创建订单")).order.id;
    await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: {
      serviceType: "PET_HOME_VISIT", preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8000,
      vaccinationStatus: "已接种，日期待核对", waterType: "过滤水", suppliesLocation: "玄关鞋柜上层", emergencyPlan: "异常联系主人；失联时联系平台人工",
      cancellationTerms: "服务开始前24小时可免费取消；不足24小时取消须双方确认退款安排。",
    } } }), "生成协议草案");
    const candidates = await json<{ candidates: Array<{ providerId: string; providerName: string }> }>(await owner.request.get(`/api/orders/${orderId}/candidates`), "候选");
    const candidate = candidates.candidates.find((item) => item.providerName === "山野照护示例店");
    expect(candidate, "狗订单必须有候选服务方（先执行 pnpm db:seed，C 要能接狗）").toBeTruthy();
    await json(await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidate!.providerId } }), "选宠托师");

    // —— 主人在手机端界面里确认方案 ——
    await owner.goto("/pet-world.html");
    await owner.evaluate((id) => (window as unknown as { ownerSelectOrder: (id: string) => void }).ownerSelectOrder(id), orderId);
    await navigate(owner, "agreement");
    await owner.getByLabel("我确认上述后端报价", { exact: true }).check();
    await owner.getByLabel("我同意上述取消条款", { exact: true }).check();
    await owner.getByRole("button", { name: "确认报价与照护方案", exact: true }).click();

    // 点击确认后直接看到纵向任务进度：只读，没有宠托师提交类按钮
    const main = owner.locator("#main-content");
    await expect(main.locator('[data-testid="owner-order-progress"]')).toBeVisible({ timeout: 30_000 });
    await expect(main).toContainText("任务进度");
    await expect(main).toContainText("等待服务方");
    for (const label of ["提交任务记录", "打开水印相机", "从相册选图", "演示定位", "我出发了", "到达签到", "补证后重新核验", "提交离开定位"]) {
      await expect(main, `主人端不应出现“${label}”`).not.toContainText(label);
    }
    expect(await main.locator('input[type="file"]').count()).toBe(0);

    // —— 左上角历史会话：标题概括任务内容，右侧小字是时间 ——
    await expect(owner.locator("#history-btn .bar-long")).toBeVisible();
    await expect(owner.locator("#history-btn .bar-short")).toBeVisible();
    const long = await owner.locator("#history-btn .bar-long").boundingBox();
    const short = await owner.locator("#history-btn .bar-short").boundingBox();
    expect(long!.width).toBeGreaterThan(short!.width);
    await owner.getByRole("button", { name: "历史会话" }).first().click();
    const row = owner.locator("[data-history-item]").first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText(pet.name);
    await expect(row).toContainText("上门");
    await expect(row.locator("[data-history-time]")).toHaveText(/今天 \d{2}:\d{2}/);
    await owner.getByRole("button", { name: "关闭历史会话" }).click();

    // —— 宠托师接单并完成服务（接口）——
    const proposed = await json<{ order: { contractReview: { current: { contractId: string; contractHash: string }; quoteCents: number } } }>(await owner.request.get(`/api/orders/${orderId}`), "读协议");
    const accepted = await json<{ visit: { id: string }; tasks: Array<{ id: string; code: string; requiredEvidence: unknown; instruction: string; verificationQuestions?: Array<{ id: string }> }> }>(
      await sitter.request.post(`/api/orders/${orderId}/provider-accept`, { data: { contractId: proposed.order.contractReview.current.contractId, contractHash: proposed.order.contractReview.current.contractHash, quoteCents: proposed.order.contractReview.quoteCents, acceptQuote: true, acceptCancellationTerms: true } }), "宠托师接单");
    await json(await sitter.request.post(`/api/visits/${accepted.visit.id}/depart`, { data: point }), "出发");
    await json(await sitter.request.post(`/api/visits/${accepted.visit.id}/check-in`, { data: point }), "签到");
    for (const task of accepted.tasks.filter((item) => item.code !== "CHECKIN" && item.code !== "CHECKOUT")) {
      const roles = Array.isArray(task.requiredEvidence) ? task.requiredEvidence.filter((role): role is "BEFORE" | "AFTER" | "SINGLE" => ["BEFORE", "AFTER", "SINGLE"].includes(String(role))) : [];
      for (const role of roles) {
        const token = await json<{ token: string }>(await sitter.request.post(`/api/tasks/${task.id}/capture-token`), "采集凭据");
        await json(await sitter.request.post(`/api/tasks/${task.id}/evidences`, { multipart: { file: { name: `${task.code}-${role}.png`, mimeType: "image/png", buffer: png }, evidenceRole: role, captureToken: token.token, idempotencyKey: `pay-${task.code}-${role}` } }), "上传证据");
      }
      const submission: Record<string, unknown> = { idempotencyKey: `pay-submit-${task.code}` };
      if (/\d+(?:\.\d+)?g/.test(task.instruction)) submission.amountG = 40;
      if (task.code === "OBSERVE") submission.observation = "状态平稳，安静观察。";
      if (task.verificationQuestions?.length) submission.answers = Object.fromEntries(task.verificationQuestions.map((question) => [question.id, pet.name]));
      await json(await sitter.request.post(`/api/tasks/${task.id}/submission`, { data: submission }), `提交 ${task.code}`);
    }
    await json(await sitter.request.post(`/api/visits/${accepted.visit.id}/check-out`, { data: point }), "签退");

    // —— 主人：进度页能看到服务方完成的每一步（含证据缩略图和核验记录），仍然没有提交类按钮 ——
    await owner.reload();
    await owner.evaluate((id) => (window as unknown as { ownerSelectOrder: (id: string) => void }).ownerSelectOrder(id), orderId);
    await navigate(owner, "progress");
    await expect(owner.locator('#main-content [data-testid="owner-order-progress"]')).toBeVisible({ timeout: 30_000 });
    await expect(owner.locator("#main-content")).toContainText("服务签退");
    await expect(owner.locator("#main-content")).not.toContainText("提交任务记录");
    await owner.getByRole("button", { name: "订单详情 ›" }).click();
    await owner.getByRole("tab", { name: "任务与材料" }).click();
    await expect(owner.locator("#main-content img[alt]").first()).toBeVisible({ timeout: 15_000 });
    await expect(owner.locator("#main-content")).toContainText("证据与任务要求相符");
    await owner.getByRole("button", { name: "任务进度 ›" }).click();

    // —— 验收 → 付款（模拟余额）——
    const before = (await json<{ wallet: { balanceCents: number } }>(await owner.request.get("/api/wallet"), "余额")).wallet.balanceCents;
    expect(before).toBe(50_000);
    await expect(owner.getByRole("button", { name: "模拟付款（扣除演示余额）" })).toHaveCount(0); // 验收前不能付款
    await navigate(owner, "report");
    await owner.getByRole("button", { name: "确认验收这一单", exact: true }).click();
    await expect(owner.getByText(/已于 .* 验收/)).toBeVisible({ timeout: 30_000 });
    await navigate(owner, "progress");
    const payCard = owner.locator('[data-pay-state="due"]');
    await expect(payCard).toBeVisible({ timeout: 30_000 });
    await expect(payCard).toContainText("演示余额 ¥500.00");
    await payCard.getByRole("button", { name: "模拟付款（扣除演示余额）" }).click();
    const paid = owner.locator('[data-pay-state="paid"]');
    await expect(paid).toBeVisible({ timeout: 30_000 });
    await expect(paid).toContainText("已从演示余额扣除");

    const wallet = (await json<{ wallet: { balanceCents: number; entries: Array<{ amountCents: number; orderId: string }> } }>(await owner.request.get("/api/wallet"), "付款后余额")).wallet;
    const amount = wallet.entries[0].amountCents;
    expect(amount).toBeLessThan(0);
    expect(wallet.balanceCents).toBe(50_000 + amount);
    expect(wallet.entries[0].orderId).toBe(orderId);
    // 重复付款不会再扣
    const again = await owner.request.post(`/api/orders/${orderId}/pay`);
    expect(again.ok()).toBe(true);
    expect((await json<{ wallet: { balanceCents: number } }>(await owner.request.get("/api/wallet"), "再看余额")).wallet.balanceCents).toBe(50_000 + amount);

    // —— 会话归档：历史里显示已付款；下一个需求开启全新的会话 ——
    await owner.getByRole("button", { name: "历史会话" }).first().click();
    const archived = owner.locator("[data-history-item]").first();
    await expect(archived).toContainText("已付款", { timeout: 30_000 });
    await expect(archived).toContainText(pet.name);
    await owner.getByRole("button", { name: "关闭历史会话" }).click();

    expect((await json<{ conversation: unknown }>(await owner.request.get("/api/conversations"), "当前会话")).conversation).toBeNull();
    await navigate(owner, "publish");
    await expect(owner.locator("#chat-thread")).toContainText("先说说宠物和这次照护需求", { timeout: 30_000 });
    await expect(owner.locator("#chat-thread")).not.toContainText(pet.name);
    await owner.locator("#chat-input").fill("想再请人照看一下我的猫");
    await owner.getByRole("button", { name: "发送" }).click();
    await expect(owner.locator("#chat-thread")).toContainText("想再请人照看一下我的猫", { timeout: 60_000 });
    // 等这一轮对话落库（用户消息 + 小栖回复）后，再看历史
    await expect(owner.locator("#chat-thread .chat-msg")).toHaveCount(2, { timeout: 60_000 });
    await owner.getByRole("button", { name: "历史会话" }).first().click();
    await expect(owner.locator("[data-history-item]")).toHaveCount(2, { timeout: 30_000 });
    await expect(owner.locator("[data-history-item]").nth(1)).toContainText("已付款");

    // 点开已付款的那次：看到它的纵向任务进度和已付款状态
    await owner.locator("[data-history-item]").nth(1).click();
    await expect(owner.locator('#main-content [data-testid="owner-order-progress"]')).toBeVisible({ timeout: 30_000 });
    await expect(owner.locator('#main-content [data-pay-state="paid"]')).toBeVisible();
  } finally {
    await ownerContext.close();
    await sitterContext.close();
  }
});
