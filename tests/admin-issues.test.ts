import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { decideAdminIssue, getAdminOrderTimeline, listAdminIssues } from "@/server/admin/issues";

const suffix = `admin-issue-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let adminId = ""; let ownerId = ""; let sitterId = ""; let petId = ""; let orderId = ""; let visitId = ""; let taskId = ""; let resolvedIssueId = ""; let resubmissionIssueId = "";

describe("independent administrator issue handling", () => {
  beforeAll(async () => {
    const [admin, owner, sitter] = await Promise.all([
      prisma.adminAccount.create({ data: { username: suffix, passwordHash: "test-only-not-loginable", displayName: "测试客服", role: "SUPPORT" } }),
      prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } }),
      prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } }),
    ]);
    adminId = admin.id; ownerId = owner.id; sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "小雪", species: "猫", profile: {}, publicPrefs: {} } }); petId = pet.id;
    const order = await prisma.order.create({ data: { ownerId, petId, sitterId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS", requestParsed: { address: "不应回传的地址" } } }); orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId } }); visitId = visit.id;
    const task = await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "WATER", title: "换水", instruction: "换水", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } }); taskId = task.id;
    const [resolved, resubmission] = await Promise.all([
      prisma.issueV13.create({ data: { orderId, taskId, type: "MISSING_EVIDENCE", severity: "HIGH", status: "HUMAN_REVIEW", reason: "后图缺失" } }),
      prisma.issueV13.create({ data: { orderId, type: "LOCATION_CONFLICT", severity: "MEDIUM", status: "HUMAN_REVIEW", reason: "定位待人工核对" } }),
    ]);
    resolvedIssueId = resolved.id; resubmissionIssueId = resubmission.id;
    await prisma.orderEventV13.create({ data: { orderId, eventType: "TEST_PRIVATE_PAYLOAD", payload: { address: "北京市详细地址", phone: "123456", location: { latitude: 1 }, issueId: resolved.id }, traceId: suffix, idempotencyKey: `${suffix}-private` } });
  });

  it("lists review cases by priority without private location data", async () => {
    const issues = await listAdminIssues({ status: "HUMAN_REVIEW", q: orderId });
    expect(issues.map((issue) => issue.id)).toEqual([resolvedIssueId, resubmissionIssueId]);
    expect(JSON.stringify(issues)).not.toContain("北京市详细地址");
    const timeline = await getAdminOrderTimeline(orderId);
    expect(JSON.stringify(timeline)).not.toContain("北京市详细地址");
    expect(JSON.stringify(timeline)).not.toContain("123456");
    expect(timeline.eventsV13[0].payload).toEqual({ fields: ["issueId"] });
  });

  it("requires a reason, writes one versioned human decision and replays idempotently", async () => {
    await expect(decideAdminIssue({ issueId: resolvedIssueId, adminId, decision: "RESOLVED", reason: "短", idempotencyKey: `${suffix}-resolve` })).rejects.toMatchObject({ code: "CONFLICT" });
    const input = { issueId: resolvedIssueId, adminId, decision: "RESOLVED" as const, reason: "人工核对原始材料后确认", idempotencyKey: `${suffix}-resolve` };
    const first = await decideAdminIssue(input);
    const replay = await decideAdminIssue(input);
    expect(first.status).toBe("RESOLVED"); expect(replay.id).toBe(first.id);
    expect(await prisma.verificationV13.count({ where: { taskId, fulfillmentState: "HUMAN_CONFIRMED" } })).toBe(1);
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    expect(await prisma.orderEventV13.count({ where: { orderId, idempotencyKey: input.idempotencyKey } })).toBe(1);
    expect(await prisma.adminActionLog.count({ where: { adminId, action: "ISSUE_HUMAN_DECISION", targetId: resolvedIssueId } })).toBe(1);
    await expect(decideAdminIssue({ ...input, idempotencyKey: `${suffix}-different` })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("requests new evidence and notifies the assigned sitter", async () => {
    const issue = await decideAdminIssue({ issueId: resubmissionIssueId, adminId, decision: "WAITING_RESUBMISSION", reason: "请补充签到定位说明", idempotencyKey: `${suffix}-resubmit` });
    expect(issue.status).toBe("WAITING_RESUBMISSION");
    const notice = await prisma.notificationV13.findFirstOrThrow({ where: { orderId, issueId: issue.id, type: "HUMAN_RESUBMISSION_REQUESTED" } });
    expect(notice.userId).toBe(sitterId);
  });
});

afterAll(async () => {
  if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
  if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
  if (adminId) await prisma.adminAccount.delete({ where: { id: adminId } }).catch(() => undefined);
});
