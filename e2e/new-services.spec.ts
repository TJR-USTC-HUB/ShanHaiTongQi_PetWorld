import { test, expect, type Page } from "@playwright/test";
import { json } from "./support/mobile-order";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const point = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };
type Accepted = { orderId: string; visitId: string; tasks: Array<{ id: string; code: string; title: string; instruction: string; requiredEvidence: unknown }> };

async function freshOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill(`13${Math.floor(Math.random() * 9)}${String(Date.now()).slice(-8)}`);
  await page.getByLabel("验证码", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(\?|$)/);
}

/** 主人发需求 → 建单 → 选山野照护示例店 → 确认协议；宠托师 C 接单 */
async function acceptedOrder(owner: Page, sitter: Page, input: { petName: string; species: string; message: string; serviceType: string }): Promise<Accepted & { review: { plan: { tasks: Array<{ code: string; checks?: Array<{ capability: string; params: Record<string, unknown> }> }> } } }> {
  const pet = (await json<{ pet: { id: string } }>(await owner.request.post("/api/pets", { data: { name: input.petName, species: input.species, profile: { personality: "亲人" } } }), "建档")).pet;
  const cid = (await json<{ conversation: { conversationId: string } }>(await owner.request.post("/api/conversations", { data: {} }), "会话")).conversation.conversationId;
  await json(await owner.request.post(`/api/conversations/${cid}/messages`, { data: { messageId: `ns-${Date.now()}`, message: input.message } }), "发需求");
  const orderId = (await json<{ order: { id: string } }>(await owner.request.post("/api/orders/from-conversation", { data: { conversationId: cid, petId: pet.id } }), "建单")).order.id;
  await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "update_details", details: {
    serviceType: input.serviceType, preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8000,
    vaccinationStatus: "主人已提供疫苗记录", emergencyPlan: "异常联系主人；失联时联系平台人工", cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费",
  } } }), "补资料");
  const candidates = await json<{ candidates: Array<{ providerId: string; providerName: string }> }>(await owner.request.get(`/api/orders/${orderId}/candidates`), "候选");
  const candidate = candidates.candidates.find((item) => item.providerName === "山野照护示例店");
  expect(candidate, "示例店要声明本服务类型").toBeTruthy();
  await json(await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidate!.providerId } }), "选服务方");
  const proposed = await json<{ order: { contractReview: { current: { contractId: string; contractHash: string; plan: { tasks: Array<{ code: string; checks?: Array<{ capability: string; params: Record<string, unknown> }> }> } }; quoteCents: number } } }>(await owner.request.get(`/api/orders/${orderId}`), "读协议");
  const review = proposed.order.contractReview;
  const consent = { contractId: review.current.contractId, contractHash: review.current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true };
  await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", ...consent } }), "主人确认");
  const accepted = await json<{ visit: { id: string }; tasks: Accepted["tasks"] }>(await sitter.request.post(`/api/orders/${orderId}/provider-accept`, { data: consent }), "接单");
  return { orderId, visitId: accepted.visit.id, tasks: accepted.tasks, review: { plan: review.current.plan } };
}

async function capture(page: Page, taskId: string, role: "BEFORE" | "AFTER", key: string) {
  const token = await json<{ token: string }>(await page.request.post(`/api/tasks/${taskId}/capture-token`), "采集凭据");
  return json(await page.request.post(`/api/tasks/${taskId}/evidences`, { multipart: { file: { name: `${key}.png`, mimeType: "image/png", buffer: png }, evidenceRole: role, captureToken: token.token, idempotencyKey: key } }), `上传 ${key}`);
}

test("洗护美容：洗澡+剪毛，每项服务前后各拍照，核验含“前后对比”项", async ({ browser }) => {
  test.setTimeout(150_000);
  const ownerCtx = await browser.newContext(); const sitterCtx = await browser.newContext();
  const owner = await ownerCtx.newPage(); const sitter = await sitterCtx.newPage();
  try {
    await freshOwner(owner);
    await sitter.goto("/login"); await json(await sitter.request.post("/api/auth/demo", { data: { demoKey: "C" } }), "登录 C");
    const petName = `洗护狗${Date.now()}`;
    const order = await acceptedOrder(owner, sitter, { petName, species: "狗", serviceType: "PET_GROOMING", message: `请为${petName}安排洗澡和剪毛，2030-01-02 09:00到10:00，海淀区，预算80元。` });
    expect(order.tasks.map((task) => task.code)).toEqual(["CHECKIN", "BATH", "TRIM", "OBSERVE", "CHECKOUT"]);
    const trim = order.review.plan.tasks.find((task) => task.code === "TRIM")!;
    expect(trim.checks!.map((check) => check.capability)).toEqual(["PHOTO_CAPTURE", "PHOTO_CAPTURE", "PHOTO_COMPARE"]);
    expect(trim.checks!.at(-1)!.params).toMatchObject({ expectation: "SHORTER" });

    await json(await sitter.request.post(`/api/visits/${order.visitId}/depart`, { data: point }), "出发");
    await json(await sitter.request.post(`/api/visits/${order.visitId}/check-in`, { data: point }), "签到");
    for (const task of order.tasks.filter((item) => item.code === "BATH" || item.code === "TRIM")) {
      await capture(sitter, task.id, "BEFORE", `${task.code}-before`);
      await capture(sitter, task.id, "AFTER", `${task.code}-after`);
      const result = await json<{ verification: { fulfillmentState: string; ruleFindings: string[] } }>(await sitter.request.post(`/api/tasks/${task.id}/submission`, { data: { idempotencyKey: `ns-${task.code}` } }), `提交${task.title}`);
      expect(result.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
      // 回归测试不开视觉模型：对比项如实标“未经模型核验”，不假装通过
      expect(result.verification.ruleFindings.some((item) => item.startsWith("PHOTO_COMPARE_UNAVAILABLE"))).toBe(true);
    }
  } finally { await ownerCtx.close(); await sitterCtx.close(); }
});

test("遛狗：宠托师实时定位上报，轨迹核对时长和距离；站着不动不通过，演示路线通过，主人能看到轨迹", async ({ browser }) => {
  test.setTimeout(180_000);
  const ownerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } }); const sitterCtx = await browser.newContext();
  const owner = await ownerCtx.newPage(); const sitter = await sitterCtx.newPage();
  try {
    await freshOwner(owner);
    await sitter.goto("/login"); await json(await sitter.request.post("/api/auth/demo", { data: { demoKey: "C" } }), "登录 C");
    const first = await acceptedOrder(owner, sitter, { petName: `遛狗A${Date.now()}`, species: "狗", serviceType: "DOG_WALKING", message: "请安排遛狗，2030-01-02 09:00到10:00，海淀区，预算80元。" });
    expect(first.tasks.map((task) => task.code)).toEqual(["CHECKIN", "WALK", "OBSERVE", "CHECKOUT"]);
    const walkCheck = first.review.plan.tasks.find((task) => task.code === "WALK")!.checks![0];
    expect(walkCheck).toMatchObject({ capability: "WALK_TRACK", params: { minMinutes: 48, minMeters: 1440 } });
    await json(await sitter.request.post(`/api/visits/${first.visitId}/depart`, { data: point }), "出发");
    await json(await sitter.request.post(`/api/visits/${first.visitId}/check-in`, { data: point }), "签到");
    const walk = first.tasks.find((task) => task.code === "WALK")!;
    // 轨迹接口只收遛狗任务的定位点，时间必须接近现在
    expect((await sitter.request.post(`/api/tasks/${first.tasks.find((task) => task.code === "OBSERVE")!.id}/track`, { data: { points: [{ latitude: 39.98, longitude: 116.3, recordedAt: new Date().toISOString() }] } })).status()).toBe(409);
    expect((await sitter.request.post(`/api/tasks/${walk.id}/track`, { data: { points: [{ latitude: 39.98, longitude: 116.3, recordedAt: new Date(Date.now() - 3_600_000).toISOString() }] } })).status()).toBe(409);
    // 只上报 3 个点（站着不动、只有 20 秒）→ 提交后不通过
    const now = Date.now();
    const still = [0, 10, 20].map((s) => ({ latitude: 39.983, longitude: 116.307, accuracyM: 8, recordedAt: new Date(now - (20 - s) * 1000).toISOString() }));
    const view = await json<{ summary: { distanceM: number } }>(await sitter.request.post(`/api/tasks/${walk.id}/track`, { data: { points: still } }), "上报定位点");
    expect(view.summary.distanceM).toBe(0);
    const short = await json<{ verification: { fulfillmentState: string; ruleFindings: string[] } }>(await sitter.request.post(`/api/tasks/${walk.id}/submission`, { data: { idempotencyKey: "walk-short" } }), "提交遛狗");
    expect(short.verification.fulfillmentState).toBe("INCONSISTENT");
    expect(short.verification.ruleFindings).toContain("WALK_TOO_SHORT");

    // 第二单：演示路线 60 分钟 / 3000 米 → 通过；主人能看到轨迹
    // 第二单换一个新主人：同一个主人两只狗时，“遛狗”会按物种把两只都列为对象
    const owner2Ctx = await browser.newContext(); const owner2 = await owner2Ctx.newPage(); await freshOwner(owner2);
    const second = await acceptedOrder(owner2, sitter, { petName: `遛狗B${Date.now()}`, species: "狗", serviceType: "DOG_WALKING", message: "请安排遛狗，2030-01-02 09:00到10:00，海淀区，预算80元。" });
    await json(await sitter.request.post(`/api/visits/${second.visitId}/depart`, { data: point }), "出发2");
    await json(await sitter.request.post(`/api/visits/${second.visitId}/check-in`, { data: point }), "签到2");
    const walk2 = second.tasks.find((task) => task.code === "WALK")!;
    const demo = await json<{ summary: { durationMinutes: number; distanceM: number }; verdict: { state: string }; demo: boolean }>(await sitter.request.post(`/api/tasks/${walk2.id}/track`, { data: { demo: { minutes: 60, meters: 3000 } } }), "模拟路线");
    expect(demo).toMatchObject({ demo: true, verdict: { state: "EVIDENCE_SUPPORTED" }, summary: { durationMinutes: 60 } });
    expect(demo.summary.distanceM).toBeGreaterThan(2800);
    const ownerView = await json<{ track: { summary: { distanceM: number }; points: unknown[]; last: { ageSeconds: number } } }>(await owner2.request.get(`/api/orders/${second.orderId}/track`), "主人看轨迹");
    expect(ownerView.track.points.length).toBeGreaterThan(10);
    expect(ownerView.track.summary.distanceM).toBe(demo.summary.distanceM);
    const done = await json<{ verification: { fulfillmentState: string; ruleFindings: string[] } }>(await sitter.request.post(`/api/tasks/${walk2.id}/submission`, { data: { idempotencyKey: "walk-ok" } }), "提交遛狗2");
    expect(done.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(done.verification.ruleFindings.some((item) => item.startsWith("WALK_TRACK:"))).toBe(true);
    // 提交后不能再上报；别人看不了这单轨迹
    expect((await sitter.request.post(`/api/tasks/${walk2.id}/track`, { data: { demo: { minutes: 60, meters: 3000 } } })).status()).toBe(409);
    // 后台：按服务类型筛选、任务与核验、遛狗轨迹、指标里的服务类型分布
    const adminCtx = await browser.newContext(); const adminPage = await adminCtx.newPage();
    await adminPage.goto("/login");
    await json(await adminPage.request.post("/api/admin/auth/login", { data: { username: process.env.ADMIN_BOOTSTRAP_USERNAME, password: process.env.ADMIN_BOOTSTRAP_PASSWORD } }), "管理员登录");
    const listed = await json<{ orders: Array<{ id: string; serviceType: string }> }>(await adminPage.request.get("/api/admin/orders?serviceType=DOG_WALKING"), "后台按服务类型筛选");
    expect(listed.orders.some((item) => item.id === second.orderId)).toBe(true);
    expect(listed.orders.every((item) => item.serviceType === "DOG_WALKING")).toBe(true);
    const fulfillment = await json<{ serviceType: string; tasks: Array<{ code: string; verifications: Array<{ fulfillmentState: string; ruleFindings: string[] }> }>; walk: { summary: { durationMinutes: number }; verdict: { state: string }; points: unknown[] } }>(await adminPage.request.get(`/api/admin/orders/${second.orderId}/fulfillment`), "后台任务与核验");
    expect(fulfillment.serviceType).toBe("DOG_WALKING");
    const walkTask = fulfillment.tasks.find((task) => task.code === "WALK")!;
    expect(walkTask.verifications[0].fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(fulfillment.walk).toMatchObject({ summary: { durationMinutes: 60 }, verdict: { state: "EVIDENCE_SUPPORTED" } });
    expect(fulfillment.walk.points.length).toBeGreaterThan(10);
    const metrics = await json<{ metrics: { serviceTypes: Array<{ status: string; count: number }> } }>(await adminPage.request.get("/api/admin/metrics"), "后台指标");
    expect(metrics.metrics.serviceTypes.find((item) => item.status === "DOG_WALKING")?.count).toBeGreaterThanOrEqual(2);
    // 页面能打开并显示任务与核验、遛狗轨迹
    await adminPage.goto(`/admin/orders/${second.orderId}`);
    await expect(adminPage.getByTestId("admin-fulfillment")).toContainText("遛狗（全程定位）", { timeout: 30_000 });
    await expect(adminPage.getByTestId("admin-walk")).toContainText("已遛 60 分钟");
    await adminCtx.close();
    const stranger = await browser.newContext(); const strangerPage = await stranger.newPage(); await freshOwner(strangerPage);
    expect((await strangerPage.request.get(`/api/orders/${second.orderId}/track`)).status()).toBe(403);
    await stranger.close(); await owner2Ctx.close();
  } finally { await ownerCtx.close(); await sitterCtx.close(); }
});
