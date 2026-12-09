import { test, expect, type Page, type APIResponse } from "@playwright/test";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function json<T>(response: APIResponse, label: string): Promise<T> {
  if (!response.ok()) throw new Error(`${label}: ${response.status()} ${await response.text()}`);
  return (await response.json() as { data: T }).data;
}

async function loginFreshOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`139${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
}

/** 宠托师在手机端真实界面里：演示定位 → 从相册选图 → 看核验记录 → 提交任务 → 签退。 */
test("手机端宠托师可提交图片，核验记录（含图片内容检查）在宠托师与主人两端可见", async ({ browser }) => {
  test.setTimeout(150_000);
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const sitter = await sitterContext.newPage();
  try {
    await loginFreshOwner(owner);
    await sitter.goto("/login");
    await json(await sitter.request.post("/api/auth/demo", { data: { demoKey: "C" } }), "登录 C");

    const pet = (await json<{ pet: { id: string; name: string } }>(await owner.request.post("/api/pets", { data: { name: `图片核验猫${Date.now()}`, species: "猫", profile: { personality: "怕生", feeding: { foodBrand: "示例猫粮", amountG: 40 } } } }), "创建宠物")).pet;
    const conversationId = (await json<{ conversation: { conversationId: string } }>(await owner.request.post("/api/conversations", { data: {} }), "创建会话")).conversation.conversationId;
    await json(await owner.request.post(`/api/conversations/${conversationId}/messages`, { data: { messageId: `evidence-ui-${Date.now()}`, message: `请为${pet.name}安排猫咪上门照护，2030-01-02 09:00开始，服务60分钟，预算80元，在海淀区。` } }), "发需求");
    const orderId = (await json<{ order: { id: string } }>(await owner.request.post("/api/orders/from-conversation", { data: { conversationId, petId: pet.id } }), "创建订单")).order.id;
    await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: {
      serviceType: "PET_HOME_VISIT", preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8000,
      vaccinationStatus: "主人已提供疫苗记录", waterType: "瓶装饮用水", suppliesLocation: "客厅收纳柜", emergencyPlan: "异常联系主人；失联时联系平台人工",
      cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费", foodBrand: "示例猫粮", feedingAmountG: 40,
    } } }), "补齐资料");
    const candidates = await json<{ candidates: Array<{ providerId: string; providerName: string }> }>(await owner.request.get(`/api/orders/${orderId}/candidates`), "候选");
    const candidate = candidates.candidates.find((item) => item.providerName === "山野照护示例店");
    expect(candidate).toBeTruthy();
    await json(await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidate!.providerId } }), "选宠托师");
    const proposed = await json<{ order: { contractReview: { current: { contractId: string; contractHash: string }; quoteCents: number } } }>(await owner.request.get(`/api/orders/${orderId}`), "读协议");
    const consent = { contractId: proposed.order.contractReview.current.contractId, contractHash: proposed.order.contractReview.current.contractHash, quoteCents: proposed.order.contractReview.quoteCents, acceptQuote: true, acceptCancellationTerms: true };
    await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", ...consent } }), "主人确认");
    const accepted = await json<{ visit: { id: string }; tasks: Array<{ id: string; code: string; title: string; instruction: string; requiredEvidence: unknown }> }>(
      await sitter.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent }), "宠托师接单");

    // —— 宠托师手机端 ——
    expect((await sitter.request.post("/api/auth/view-mode", { data: { mode: "sitter" } })).ok()).toBe(true);
    await sitter.goto("/pet-world.html");
    await expect(sitter.locator("#role-pill")).toHaveText("宠托师");
    await sitter.evaluate(() => (window as unknown as { navigateTo: (page: string) => void }).navigateTo("line"));
    const main = sitter.locator("#main-content");
    await expect(main).toContainText("任务线", { timeout: 30_000 });

    // 演示定位：出发、到达签到（记录里标注“演示定位”）
    await sitter.getByRole("button", { name: "演示定位：我出发了" }).click();
    await expect(sitter.getByRole("button", { name: "演示定位：到达签到" })).toBeVisible({ timeout: 30_000 });
    await sitter.getByRole("button", { name: "演示定位：到达签到" }).click();
    await expect(main).toContainText("演示定位", { timeout: 30_000 });
    await expect(main).toContainText("定位显示在约定区域附近");

    // 从相册选图：每个协议要求的角色都传一张
    let uploaded = 0;
    for (const task of accepted.tasks) {
      const roles = Array.isArray(task.requiredEvidence) ? task.requiredEvidence.filter((role): role is "BEFORE" | "AFTER" | "SINGLE" => role === "BEFORE" || role === "AFTER" || role === "SINGLE") : [];
      if (!roles.length) continue;
      await sitter.locator(`[data-task-open="${task.id}"]`).click();
      const detail = sitter.locator("#sitter-task-dialog");
      let taskUploaded = 0;
      for (const role of roles) {
        const input = sitter.locator(`input[type="file"][onchange*="uploadFile('${task.id}','${role}'"]`);
        await input.setInputFiles({ name: `${task.code}-${role}.png`, mimeType: "image/png", buffer: png });
        uploaded += 1;
        taskUploaded += 1;
        await expect(detail.locator('img[alt]:not([alt=""])')).toHaveCount(taskUploaded, { timeout: 60_000 });
      }
      await expect(detail).toContainText("补充上传（非站内相机）");
      await expect(detail).toContainText("图片内容未经模型核验");
      await expect(detail).toContainText("图片内容核验未启用");
      await expect(detail).toContainText(/核验：/);
      await sitter.getByRole("button", { name: "关闭任务详情" }).click();
    }
    expect(uploaded).toBeGreaterThan(0);

    // 提交每个任务的记录（核验题按宠物名回答）
    for (const task of accepted.tasks.filter((item) => item.code !== "CHECKIN" && item.code !== "CHECKOUT")) {
      await sitter.locator(`[data-task-open="${task.id}"]`).click();
      const amount = sitter.locator(`#sitter-amount-${task.id}`);
      if (await amount.count()) await amount.fill("40");
      const observation = sitter.locator(`#sitter-observation-${task.id}`);
      if (await observation.count()) await observation.fill("状态平稳，安静观察。");
      for (const question of await sitter.locator(`[data-sitter-question="${task.id}"]`).all()) await question.fill(pet.name);
      await sitter.locator(`button[onclick*="submitTask('${task.id}')"]`).click();
      await expect(sitter.locator(`button[onclick*="submitTask('${task.id}')"]`)).toHaveText("已提交", { timeout: 60_000 });
      await sitter.getByRole("button", { name: "关闭任务详情" }).click();
    }
    await sitter.getByRole("button", { name: "演示定位：签退并生成报告草案" }).click();
    await expect(sitter.getByRole("button", { name: /查看服务报告草案/ })).toBeVisible({ timeout: 60_000 });

    // —— 主人端同一订单：能看到同一批证据缩略图与核验记录 ——
    await owner.goto("/pet-world.html");
    await expect(owner.locator("#main-content")).toContainText(pet.name, { timeout: 30_000 });
    await owner.evaluate(() => (window as unknown as { navigateTo: (page: string) => void }).navigateTo("progress"));
    // 主人端纵向任务进度可查同一批证据与核验记录（只读）
    await expect(owner.locator('#main-content [data-testid="owner-order-progress"]')).toBeVisible({ timeout: 30_000 });
    await owner.getByRole("button", { name: "订单详情 ›" }).click();
    await owner.getByRole("tab", { name: "任务与材料" }).click();
    await expect(owner.locator('#main-content img[alt]:not([alt=""])').first()).toBeVisible({ timeout: 15_000 });
    await owner.getByRole("tab", { name: "服务报告" }).click();
    await owner.getByRole("button", { name: "查看报告与验收" }).click();
    await expect(owner.locator("#main-content")).toContainText("图片内容未经模型核验", { timeout: 15_000 });
    await expect(owner.locator('#main-content img[alt]:not([alt=""])').first()).toBeVisible();
  } finally {
    await ownerContext.close();
    await sitterContext.close();
  }
});
