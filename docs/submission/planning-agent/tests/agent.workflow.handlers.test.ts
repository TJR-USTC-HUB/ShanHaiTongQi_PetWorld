import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createWorkflowToolHandlers } from "@/server/agent/workflow-runner";

const suffix = `agent-handler-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let sitterId = "";
let orderId = "";
let taskId = "";

beforeAll(async () => {
  const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
  const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
  ownerId = owner.id;
  sitterId = sitter.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "核验猫", species: "猫", profile: {}, publicPrefs: {} } });
  const order = await prisma.order.create({ data: { ownerId, sitterId, petId: pet.id, source: "PLATFORM_MATCHED", status: "SUBMITTED", priceCents: 3000 } });
  orderId = order.id;
  const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
  const task = await prisma.taskV13.create({ data: { orderId, visitId: visit.id, contractVersion: 1, code: "OBSERVE", title: "观察", instruction: "记录观察", requiredEvidence: [], verificationQuestions: [] } });
  taskId = task.id;
  await prisma.careContractV13.create({ data: {
    orderId,
    version: 1,
    content: { tasks: [{ code: "OBSERVE", checks: [{ id: "OBSERVE-TEXT", capability: "TEXT_NOTE", explanation: "能说明是否提交观察文字" }] }] },
    requiredEvidence: [],
    verificationQuestions: [],
    contractHash: `${suffix}-contract`,
    approvalStatus: "ACTIVE",
  } });
});

afterAll(async () => {
  if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, sitterId] } } });
});

describe("agent verification and report handlers", () => {
  it("get_submission 返回每张照片的前后角色和缺失角色，模型不用反复查询", async () => {
    const handlers = createWorkflowToolHandlers(prisma);
    const context = { orderId, actorId: sitterId, stage: "verification" as const, audience: "SITTER" as const, traceId: `${suffix}-sub`, db: prisma, modelMode: "model" as const };
    const task = await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } });
    const water = await prisma.taskV13.create({ data: { orderId, visitId: task.visitId, contractVersion: 1, code: "WATER", title: "换水", instruction: "换水", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } });
    await prisma.evidenceV13.create({ data: { orderId, visitId: task.visitId, taskId: water.id, uploaderId: sitterId, sourceState: "CAPTURE_FLOW_BOUND", evidenceRole: "BEFORE", originalObjectKey: `${suffix}.o`, previewObjectKey: `${suffix}.p`, sha256: `${suffix}-sha`, byteLength: 10 } });
    const result = await handlers.get_submission({ orderId, taskId: water.id }, context) as { evidences: Array<{ role: string }>; requiredRoles: string[]; missingRoles: string[]; objectiveFindings: string[] };
    expect(result.evidences.map((item) => item.role)).toEqual(["BEFORE"]);
    expect(result.requiredRoles).toEqual(["BEFORE", "AFTER"]);
    expect(result.missingRoles).toEqual(["AFTER"]);
    expect(result.objectiveFindings).toEqual(["前图已上传", "缺少后图"]);
    await prisma.taskV13.delete({ where: { id: water.id } }); // 不影响同一订单里其他用例的事实表
  });

  it("writes a real versioned verification without changing task state", async () => {
    const handlers = createWorkflowToolHandlers(prisma);
    const context = { orderId, actorId: sitterId, stage: "verification" as const, audience: "SITTER" as const, traceId: `${suffix}-trace`, db: prisma, modelMode: "model" as const };
    const first = await handlers.record_check_result({ orderId, taskId, checkId: "OBSERVE-TEXT", contractVersion: 1, finding: "观察文字已提交", recommendedAction: "ACCEPT" }, context) as { saved: boolean };
    const second = await handlers.record_check_result({ orderId, taskId, checkId: "OBSERVE-TEXT", contractVersion: 1, finding: "复核后仍需人工确认", recommendedAction: "HUMAN_REVIEW" }, context) as { saved: boolean };
    expect(first.saved).toBe(true);
    expect(second.saved).toBe(true);
    const rows = await prisma.verificationV13.findMany({ where: { taskId }, orderBy: { version: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.version)).toEqual([1, 2]);
    expect(rows[0].fulfillmentState).toBe("SELF_REPORTED");
    expect(rows[1].fulfillmentState).toBe("HUMAN_REVIEW");
    const replay = await handlers.record_check_result({ orderId, taskId, checkId: "OBSERVE-TEXT", contractVersion: 1, finding: "复核后仍需人工确认", recommendedAction: "HUMAN_REVIEW" }, context) as { verificationId: string; version: number };
    expect(replay.version).toBe(2);
    expect(replay.verificationId).toBe(rows[1].id);
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).status).toBe("PENDING");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "AGENT_CHECK_FINDING_RECORDED" } })).toBe(2);
  });

  it("rejects unknown report references and persists validated report facts", async () => {
    const handlers = createWorkflowToolHandlers(prisma);
    const context = { orderId, actorId: ownerId, stage: "summary" as const, audience: "OWNER" as const, traceId: `${suffix}-report-trace`, db: prisma, modelMode: "rule" as const };
    await expect(handlers.write_report_draft({ orderId, summary: "摘要", factRefs: ["missing-fact"] }, context)).rejects.toThrow("AGENT_FACT_REFERENCE_NOT_FOUND");
    const report = await handlers.write_report_draft({ orderId, summary: "根据已记录事实生成的摘要", factRefs: [taskId] }, context) as { reportId: string; saved: boolean };
    expect(report.saved).toBe(true);
    const row = await prisma.reportV13.findUniqueOrThrow({ where: { id: String(report.reportId) } });
    expect(row.status).toBe("DRAFT");
    expect(row.snapshot).toMatchObject({ orderId, state: "DRAFT", generationMode: "rule" });
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "AGENT_REPORT_DRAFT_WRITTEN" } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("SUBMITTED");
  });

  it("makes issue and notification drafts append-only and idempotent", async () => {
    const handlers = createWorkflowToolHandlers(prisma);
    const context = { orderId, actorId: sitterId, stage: "verification" as const, audience: "SITTER" as const, traceId: `${suffix}-issue-trace`, db: prisma, modelMode: "rule" as const };
    const issueInput = { orderId, taskId, type: "MISSING_EVIDENCE", reason: "缺少完成后照片", traceId: context.traceId, idempotencyKey: `${suffix}-issue` };
    const first = await handlers.open_issue(issueInput, context) as { issueId: string };
    const second = await handlers.open_issue(issueInput, context) as { issueId: string };
    expect(second.issueId).toBe(first.issueId);
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "AGENT_ISSUE_OPENED", idempotencyKey: issueInput.idempotencyKey } })).toBe(1);
    const notificationInput = { orderId, recipient: "OWNER" as const, message: "请补交完成后照片", priority: "HIGH" as const, idempotencyKey: `${suffix}-notice` };
    const notice1 = await handlers.notify(notificationInput, context) as { notificationId: string };
    const notice2 = await handlers.notify(notificationInput, context) as { notificationId: string };
    expect(notice2.notificationId).toBe(notice1.notificationId);
    expect(await prisma.notificationV13.count({ where: { orderId, type: "AGENT_WORKFLOW" } })).toBe(1);
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "AGENT_NOTIFICATION_SENT", idempotencyKey: notificationInput.idempotencyKey } })).toBe(1);
  });

  it("replaces unsafe report prose with a factual rule summary", async () => {
    const handlers = createWorkflowToolHandlers(prisma);
    const context = { orderId, actorId: ownerId, stage: "summary" as const, audience: "OWNER" as const, traceId: `${suffix}-policy-trace`, db: prisma, modelMode: "model" as const };
    const result = await handlers.write_report_draft({ orderId, summary: "全部核验通过，可信度 99%", factRefs: [taskId] }, context) as { reportId: string };
    const row = await prisma.reportV13.findUniqueOrThrow({ where: { id: result.reportId } });
    const snapshot = row.snapshot as { summary?: string; generationMode?: string };
    expect(snapshot.summary).not.toContain("全部核验通过");
    expect(snapshot.summary).not.toContain("99%");
    expect(snapshot.generationMode).toBe("rule");
  });
});
