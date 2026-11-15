import { test, expect, type Page, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const point = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };

async function json<T>(response: APIResponse, label: string): Promise<T> {
  if (!response.ok()) throw new Error(`${label}: ${response.status()} ${await response.text()}`);
  const body = await response.json() as { data: T };
  return body.data;
}

async function login(page: Page, key: "A" | "C" | "ADMIN") {
  await page.goto("/login");
  await json(await page.request.post("/api/auth/demo", { data: { demoKey: key } }), `登录 ${key}`);
}

async function capture(page: Page, taskId: string, role: "BEFORE" | "AFTER" | "SINGLE", key: string) {
  const token = await json<{ token: string }>(await page.request.post(`/api/tasks/${taskId}/capture-token`), "领取采集凭据");
  return json(await page.request.post(`/api/tasks/${taskId}/evidences`, {
    multipart: {
      file: { name: `${key}.png`, mimeType: "image/png", buffer: png },
      evidenceRole: role,
      captureToken: token.token,
      idempotencyKey: `full-chain-${key}`,
    },
  }), `上传 ${key}`);
}
async function assertNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("full chain: 两个上下文完成发需求、履约、报告验收和计费", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const sitter = await sitterContext.newPage();
  try {
    await login(owner, "A");
    await login(sitter, "C");
    const petData = await json<{ pet: { id: string; name: string } }>(await owner.request.post("/api/pets", { data: { name: `全链路猫${Date.now()}`, species: "猫", profile: { personality: "怕生", feeding: { amountG: 40 }, careNotes: "保持安静" } } }), "建档");
    const conversation = await json<{ conversation: { conversationId: string } }>(await owner.request.post("/api/conversations", { data: {} }), "创建会话");
    const conversationId = conversation.conversation.conversationId;
    await json(await owner.request.post(`/api/conversations/${conversationId}/messages`, { data: { messageId: `full-chain-${Date.now()}`, message: `请为${petData.pet.name}安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算45元。` } }), "发布需求");
    const orderData = await json<{ order: { id: string } }>(await owner.request.post("/api/orders/from-conversation", { data: { conversationId, petId: petData.pet.id } }), "创建订单");
    const orderId = orderData.order.id;
    const contractData = await json<{ contract: { id: string } }>(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "draft" } }), "生成协议");
    await json(await owner.request.post(`/api/orders/${orderId}/contract`, { data: { action: "approve", contractId: contractData.contract.id } }), "确认协议");
    const candidates = await json<{ candidates: Array<{ providerId: string; quoteCents: number }> }>(await owner.request.get(`/api/orders/${orderId}/candidates`), "候选服务方");
    expect(candidates.candidates.length).toBeGreaterThan(0);
    await json(await owner.request.post(`/api/orders/${orderId}/select-provider`, { data: { providerId: candidates.candidates[0].providerId } }), "选择服务方");
    const accepted = await json<{ order: { status: string }; visit: { id: string }; tasks: Array<{ id: string; code: string; title: string; instruction: string; requiredEvidence: unknown }> }>(await sitter.request.post(`/api/orders/${orderId}/provider-accept`, { data: {} }), "服务方接单");
    expect(accepted.order.status).toBe("CONFIRMED");
    await json(await sitter.request.post(`/api/visits/${accepted.visit.id}/depart`, { data: point }), "出发");
    const checkedIn = await json<{ locationState: string }>(await sitter.request.post(`/api/visits/${accepted.visit.id}/check-in`, { data: point }), "签到");
    expect(checkedIn.locationState).toBe("LOCATION_PLAUSIBLE");
    const startedOrder = await json<{ order: { status: string } }>(await sitter.request.get(`/api/orders/${orderId}`), "读取履约状态");
    expect(startedOrder.order.status).toBe("IN_PROGRESS");
    // The protocol owns the task list. Rendered task codes may evolve, so the
    // e2e flow submits every generated task from its verification contract.
    for (const current of accepted.tasks) {
      const roles = Array.isArray(current.requiredEvidence) ? current.requiredEvidence.filter((role): role is "BEFORE" | "AFTER" | "SINGLE" => role === "BEFORE" || role === "AFTER" || role === "SINGLE") : [];
      for (const [index, role] of roles.entries()) await capture(sitter, current.id, role, `${current.code.toLowerCase()}-${role.toLowerCase()}-${index}`);
      const submission: Record<string, unknown> = {};
      if (/\d+(?:\.\d+)?g/.test(current.instruction)) submission.amountG = 40;
      if (/观察|状态/.test(`${current.code}${current.title}${current.instruction}`)) submission.observation = "状态平稳，安静观察。";
      await json(await sitter.request.post(`/api/tasks/${current.id}/submission`, { data: { ...submission, idempotencyKey: `full-chain-${current.code}` } }), `提交${current.title}`);
    }
    const checkout = await json<{ report: { id: string } }>(await sitter.request.post(`/api/visits/${accepted.visit.id}/check-out`, { data: point }), "签退");
    const report = await json<{ report: { id: string } }>(await owner.request.get(`/api/orders/${orderId}/reports/latest`), "读取报告");
    expect(report.report.id).toBe(checkout.report.id);
    await json(await owner.request.post(`/api/reports/${report.report.id}/accept`, { data: {} }), "验收报告");
    await json(await owner.request.post(`/api/orders/${orderId}/rating`, { data: { kind: "service", score: 5 } }), "服务评分");
    const final = await json<{ order: { status: string }; entries?: unknown[] }>(await owner.request.get(`/api/orders/${orderId}`), "读取完成订单");
    expect(final.order.status).toBe("COMPLETED");
    const billing = await json<{ entries: Array<{ feeType: string; state: string }> }>(await owner.request.get(`/api/orders/${orderId}/billing`), "读取费用");
    expect(billing.entries).toEqual(expect.arrayContaining([expect.objectContaining({ feeType: "PLATFORM_COMMISSION", state: "SIMULATED" })]));

    const timeline = await json<{ timeline: { runs: Array<{ stage: string; memoryVersion: number }>; toolCalls: Array<{ stage: string }> } }>(await owner.request.get(`/api/orders/${orderId}/agent/timeline`), "读取 AI 工作流时间线");
    expect(new Set(timeline.timeline.runs.map((run) => run.stage))).toEqual(new Set(["intake-planning", "verification", "summary"]));
    const memoryVersions = timeline.timeline.runs.map((run) => run.memoryVersion);
    expect(Math.max(...memoryVersions)).toBeGreaterThan(Math.min(...memoryVersions));
    expect(timeline.timeline.toolCalls.length).toBeGreaterThan(0);

    await owner.goto(`/orders/${orderId}`);
    await expect(owner.getByText(/完成|报告|订单/).first()).toBeVisible();
    await assertNoHorizontalOverflow(owner);
    await sitter.goto(`/sitter/orders/${orderId}`);
    await expect(sitter.getByText(/任务线|喂食|换水/).first()).toBeVisible();
    await assertNoHorizontalOverflow(sitter);
    const adminContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const admin = await adminContext.newPage();
    try {
      await login(admin, "ADMIN");
      await admin.goto("/admin");
      // The first admin metrics request compiles the route in Next dev mode;
      // allow the same startup budget as the other page-level assertions.
      await expect(admin.getByTestId("admin-metrics")).toContainText("数据库实时统计", { timeout: 30_000 });
      await assertNoHorizontalOverflow(admin);
    } finally {
      await adminContext.close();
    }
  } finally {
    await ownerContext.close();
    await sitterContext.close();
  }
});

test("阶段订单补交后工单解决并更新主人进度", async ({ browser }) => {
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sitterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const owner = await ownerContext.newPage();
  const sitter = await sitterContext.newPage();
  const stagePrisma = new PrismaClient();
  try {
    await login(owner, "A");
    await login(sitter, "C");
    const stage = await stagePrisma.order.findFirst({ where: { requestId: { startsWith: "stage-demo:" }, status: "IN_PROGRESS" }, select: { id: true } });
    test.skip(!stage, "未运行 pnpm demo:seed-stages，跳过阶段订单检查");
    const detail = await json<{ order: { visitsV13: Array<{ tasks: Array<{ id: string; code: string; issues: Array<{ id: string; status: string }> }> }>; eventsV13: Array<{ eventType: string }> } }>(await sitter.request.get(`/api/orders/${stage!.id}`), "读取阶段订单");
    const water = detail.order.visitsV13[0]?.tasks.find((task) => task.code === "WATER");
    const issue = water?.issues.find((item) => item.status !== "RESOLVED");
    expect(water).toBeTruthy(); expect(issue).toBeTruthy();
    await owner.goto(`/orders/${stage!.id}`);
    await expect(owner.getByText(/订单进度|服务报告/).first()).toBeVisible();
    await assertNoHorizontalOverflow(owner);
    await sitter.goto(`/sitter/orders/${stage!.id}`);
    await expect(sitter.getByText(/任务线|换水/).first()).toBeVisible();
    await assertNoHorizontalOverflow(sitter);
    await capture(sitter, water!.id, "AFTER", "stage-water-after");
    const rechecked = await json<{ result: { fulfillmentState: string } }>(await sitter.request.post(`/api/issues/${issue!.id}/recheck`, { data: {} }), "补证重验");
    expect(rechecked.result.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    await owner.reload();
    await expect(owner.getByText("补证工单已解决")).toBeVisible();
    const updated = await json<{ order: { eventsV13: Array<{ eventType: string }> } }>(await owner.request.get(`/api/orders/${stage!.id}`), "读取更新进度");
    expect(updated.order.eventsV13.some((event) => event.eventType === "ISSUE_RESOLVED")).toBe(true);
  } finally {
    await stagePrisma.$disconnect();
    await ownerContext.close();
    await sitterContext.close();
  }
});
