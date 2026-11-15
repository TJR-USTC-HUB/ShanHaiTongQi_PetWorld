import "dotenv/config";
import { Prisma, PrismaClient, OrderSource, OrderStatusV13, ReportStatusV13, TaskStatusV13 } from "@prisma/client";

/**
 * Create deterministic, read-only fixtures for reviewing each order stage.
 * This script intentionally writes through Prisma: it is a fixture generator,
 * while scripts/demo-run.ts exercises the public HTTP API end to end.
 */
const prisma = new PrismaClient();
const PREFIX = "stage-demo:";

type Stage = "PLAN_REVIEW" | "PROVIDER_PENDING" | "CONFIRMED" | "IN_PROGRESS" | "ACCEPTANCE_PENDING" | "COMPLETED";

const contractTasks = [
  { code: "FEED", title: "喂食", instruction: "按档案喂食 40g 猫粮", requiredEvidence: ["SINGLE"], verificationQuestions: [] },
  { code: "WATER", title: "换水", instruction: "更换饮水并确认清洁", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] },
  { code: "OBSERVE", title: "观察", instruction: "观察状态并记录文字", requiredEvidence: [], verificationQuestions: [] },
];

function json(value: unknown) { return value as Prisma.InputJsonValue; }

async function addEvent(orderId: string, eventType: string, idempotencyKey: string, payload: Prisma.InputJsonValue, actorId?: string) {
  await prisma.orderEventV13.create({ data: { orderId, eventType, idempotencyKey, actorId, payload: json(payload), traceId: `tr_stage_${idempotencyKey}` } });
}

async function createFixture(input: { ownerId: string; petId: string; providerId: string; sitterId: string; stage: Stage; index: number; source?: OrderSource; requestKey?: string }) {
  const status = input.stage as OrderStatusV13;
  const hasVisit = ["IN_PROGRESS", "ACCEPTANCE_PENDING", "COMPLETED"].includes(input.stage);
  const providerAccepted = hasVisit || input.stage === "CONFIRMED";
  const order = await prisma.order.create({ data: {
    source: input.source ?? OrderSource.PLATFORM_MATCHED,
    requestId: `${PREFIX}${input.requestKey ?? input.stage.toLowerCase()}`,
    ownerId: input.ownerId,
    petId: input.petId,
    providerId: providerAccepted ? input.providerId : null,
    sitterId: providerAccepted ? input.sitterId : null,
    serviceType: "CAT_HOME_VISIT",
    status,
    requestRaw: `阶段演示 ${input.stage}`,
    requestParsed: json({ known: { serviceType: "CAT_HOME_VISIT", petId: input.petId, preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 4500 } }),
    district: "海淀区",
    addressRef: providerAccepted ? "stage-demo-address" : null,
    priceCents: 4500,
    pricingSnapshot: json({ serviceLocation: { latitude: 39.983, longitude: 116.307 }, quoteCents: 4500, distanceM: 1000 }),
    ownerConfirmedAt: input.stage === "PLAN_REVIEW" ? null : new Date(),
    providerConfirmedAt: providerAccepted ? new Date() : null,
    sourceLockedAt: new Date(),
  } });
  const contract = await prisma.careContractV13.create({ data: {
    orderId: order.id,
    version: 1,
    content: json({ schemaVersion: "1.3", summary: "阶段演示照护方案", tasks: contractTasks }),
    requiredEvidence: json(contractTasks.map((task) => task.requiredEvidence)),
    verificationQuestions: json([]),
    contractHash: `stage-contract-${input.index}`,
    approvalStatus: input.stage === "PLAN_REVIEW" ? "DRAFT" : "ACTIVE",
    approvedByOwnerAt: input.stage === "PLAN_REVIEW" ? null : new Date(),
    acceptedByProviderAt: providerAccepted ? new Date() : null,
  } });

  if (!hasVisit) {
    if (input.stage === "PROVIDER_PENDING" || input.stage === "CONFIRMED") await addEvent(order.id, "CONTRACT_APPROVED", `stage-contract-approved:${input.requestKey ?? input.stage}`, { contractId: contract.id }, input.ownerId);
    if (input.stage === "CONFIRMED") await addEvent(order.id, "PROVIDER_ACCEPTED", `stage-provider-accepted:${input.requestKey ?? input.stage}`, { providerId: input.providerId }, input.sitterId);
    return order;
  }

  // Evidence captured while reviewing a seeded IN_PROGRESS order must fall
  // inside its visit window. Keep the fixture window relative to seed time so
  // the recheck endpoint does not classify fresh uploads as stale evidence.
  const plannedStart = new Date(Date.now() - 5 * 60_000);
  const plannedEnd = new Date(Date.now() + 55 * 60_000);
  const visit = await prisma.visitV13.create({ data: { orderId: order.id, sitterId: input.sitterId, plannedStart, plannedEnd, checkinState: "LOCATION_PLAUSIBLE", checkinAt: new Date() } });
  const tasks = await Promise.all(contractTasks.map((task, sequenceNo) => prisma.taskV13.create({ data: {
    orderId: order.id, visitId: visit.id, contractVersion: 1, sequenceNo, code: task.code, title: task.title, instruction: task.instruction,
    requiredEvidence: json(task.requiredEvidence), verificationQuestions: json(task.verificationQuestions),
    status: input.stage === "IN_PROGRESS" ? TaskStatusV13.PENDING : TaskStatusV13.SUBMITTED,
    fulfillmentState: input.stage === "IN_PROGRESS" ? "INSUFFICIENT" : "EVIDENCE_SUPPORTED",
    submittedAt: input.stage === "IN_PROGRESS" ? null : new Date("2030-01-02T01:30:00.000Z"),
    submission: input.stage === "IN_PROGRESS" ? undefined : json(task.code === "FEED" ? { amountG: 40 } : task.code === "OBSERVE" ? { observation: "状态平稳" } : {}),
  } })));
  await addEvent(order.id, "PROVIDER_ACCEPTED", "stage-provider-accepted", { visitId: visit.id }, input.sitterId);
  await addEvent(order.id, "CHECK_IN", "stage-check-in", { visitId: visit.id, state: "LOCATION_PLAUSIBLE" }, input.sitterId);
  if (input.stage === "IN_PROGRESS") {
    const waterTask = tasks[1];
    if (waterTask) await prisma.evidenceV13.create({ data: { orderId: order.id, visitId: visit.id, taskId: waterTask.id, uploaderId: input.sitterId, sourceState: "CAPTURE_FLOW_BOUND", evidenceRole: "BEFORE", originalObjectKey: "stage-demo/before.jpg", previewObjectKey: "stage-demo/before.webp", sha256: `stage-before-${input.index}`, byteLength: 1, idempotencyKey: `stage-before:${input.index}` } });
    const issue = await prisma.issueV13.create({ data: { orderId: order.id, taskId: tasks[1]?.id, type: "MISSING_EVIDENCE", severity: "MEDIUM", status: "WAITING_RESUBMISSION", reason: "换水缺少后图" } });
    await prisma.notificationV13.create({ data: { userId: input.ownerId, orderId: order.id, issueId: issue.id, type: "EVIDENCE_FIX_REQUIRED", priority: "NORMAL", message: "换水缺少后图", traceId: `tr_stage_issue_${input.index}` } });
    await addEvent(order.id, "ISSUE_OPENED", "stage-issue-opened", { issueId: issue.id, taskId: tasks[1]?.id, type: issue.type }, input.sitterId);
    return order;
  }

  await addEvent(order.id, "TASKS_SUBMITTED", "stage-tasks-submitted", { taskIds: tasks.map((task) => task.id) }, input.sitterId);
  const report = await prisma.reportV13.create({ data: { orderId: order.id, contractVersion: 1, status: input.stage === "COMPLETED" ? ReportStatusV13.ACCEPTED : ReportStatusV13.READY_FOR_REVIEW, acceptedBy: input.stage === "COMPLETED" ? input.ownerId : null, acceptedAt: input.stage === "COMPLETED" ? new Date() : null, snapshot: json({ orderId: order.id, contractVersion: 1, items: tasks.map((task) => ({ taskId: task.id, evidenceIds: [], verificationIds: [], issueIds: [], fulfillmentState: "EVIDENCE_SUPPORTED" })), state: input.stage === "COMPLETED" ? "ACCEPTED" : "DRAFT", generatedAt: new Date().toISOString() }) } });
  await addEvent(order.id, "REPORT_READY", "stage-report-ready", { reportId: report.id }, input.sitterId);
  if (input.stage === "COMPLETED") {
    await prisma.visitV13.update({ where: { id: visit.id }, data: { checkoutState: "LOCATION_PLAUSIBLE", checkoutAt: new Date("2030-01-02T02:00:00.000Z") } });
    const feeType = input.source === OrderSource.MERCHANT_OWNED ? "TOOL_FEE" : "PLATFORM_COMMISSION";
    await prisma.billingEntryV13.create({ data: { orderId: order.id, feeType, grossAmountCents: 4500, platformFeeCents: input.source === OrderSource.MERCHANT_OWNED ? 200 : 450, providerShareCents: input.source === OrderSource.MERCHANT_OWNED ? 4300 : 4050, state: "SIMULATED" } });
    await addEvent(order.id, "ORDER_COMPLETED", "stage-completed", { reportId: report.id }, input.ownerId);
  }
  return order;
}

async function main() {
  const owner = await prisma.user.findUnique({ where: { demoKey: "A" } });
  const sitter = await prisma.user.findUnique({ where: { demoKey: "C" } });
  const pet = await prisma.pet.findUnique({ where: { slug: "naitang-demo" } });
  const provider = sitter ? await prisma.providerProfile.findFirst({ where: { userId: sitter.id, status: "approved", isListed: true } }) : null;
  if (!owner || !sitter || !pet || !provider) throw new Error("请先执行 pnpm db:seed，缺少演示用户、宠物或服务方");
  await prisma.order.deleteMany({ where: { requestId: { startsWith: PREFIX } } });
  const stages: Array<{ key: Stage; label: string }> = [
    { key: "PLAN_REVIEW", label: "待确认协议" },
    { key: "PROVIDER_PENDING", label: "待接单" },
    { key: "IN_PROGRESS", label: "服务中且有一张待补证工单" },
    { key: "ACCEPTANCE_PENDING", label: "待验收" },
    { key: "COMPLETED", label: "已完成" },
  ];
  const rows = [];
  for (const [index, stage] of stages.entries()) {
    const order = await createFixture({ ownerId: owner.id, petId: pet.id, providerId: provider.id, sitterId: sitter.id, stage: stage.key, index });
    rows.push({ label: stage.label, status: stage.key, ownerUrl: `/orders/${order.id}`, sitterUrl: `/sitter/orders/${order.id}` });
  }
  const p9 = await createFixture({ ownerId: owner.id, petId: pet.id, providerId: provider.id, sitterId: sitter.id, stage: "CONFIRMED", index: 20, requestKey: "p9-start" });
  const p10 = await createFixture({ ownerId: owner.id, petId: pet.id, providerId: provider.id, sitterId: sitter.id, stage: "ACCEPTANCE_PENDING", index: 21, requestKey: "p10-start" });
  const merchant = await createFixture({ ownerId: owner.id, petId: pet.id, providerId: provider.id, sitterId: sitter.id, stage: "COMPLETED", index: 22, requestKey: "merchant-owned", source: OrderSource.MERCHANT_OWNED });
  rows.push({ label: "P8 起点：档案已建，未下单", status: "P8", ownerUrl: "/assistant", sitterUrl: "/assistant" });
  rows.push({ label: "P9 起点：协议已确认，宠托师已接单", status: "CONFIRMED", ownerUrl: `/orders/${p9.id}`, sitterUrl: `/sitter/orders/${p9.id}` });
  rows.push({ label: "P10 起点：服务已完成，待验收", status: "ACCEPTANCE_PENDING", ownerUrl: `/orders/${p10.id}`, sitterUrl: `/sitter/orders/${p10.id}` });
  rows.push({ label: "商家自有单：已完成", status: "MERCHANT_OWNED", ownerUrl: `/orders/${merchant.id}`, sitterUrl: `/sitter/orders/${merchant.id}` });
  console.log("[demo:seed-stages] PASS");
  for (const row of rows) console.log(`[demo:seed-stages] ${row.label} (${row.status}) 主人 ${row.ownerUrl} 宠托师 ${row.sitterUrl}`);
}

main().catch((error) => { console.error(`[demo:seed-stages] FAIL: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }).finally(() => prisma.$disconnect());
