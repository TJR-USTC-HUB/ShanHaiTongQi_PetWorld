import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { verifyMock } = vi.hoisted(() => ({ verifyMock: vi.fn() }));

vi.mock("@/server/orders/fulfillment", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/orders/fulfillment")>();
  return { ...actual, verifyTaskForAdmin: verifyMock };
});

import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { AdminAuthError } from "@/server/admin/auth";
import { executeAdminTaskReverify, readAdminTaskReverify, type AdminTaskReverifyResult } from "@/server/admin/task-reverify";

const prefix = `reverify-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
const KIND = "ADMIN_TASK_REVERIFY";

let ownerId = "";
let petId = "";
let orderId = "";
let visitId = "";
let taskId = "";
let otherOrderId = "";
let otherVisitId = "";
let otherTaskId = "";
let superAdminId = "";
let reviewerAdminId = "";
let disabledAdminId = "";
let seq = 0;

function nextKey(tag = "k"): string {
  seq += 1;
  return `${prefix}-${tag}-${seq}`.replace(/[^A-Za-z0-9_:-]/g, "-").slice(0, 90);
}

function fakeVerification(id: string, version: number, state = "EVIDENCE_SUPPORTED", reason: string | null = null): AdminTaskReverifyResult["verification"] {
  return { id, version, fulfillmentState: state, reason };
}

async function jobCountFor(task: string, adminId: string): Promise<number> {
  return prisma.dataMaintenanceJob.count({ where: { kind: KIND, createdByAdminId: adminId, input: { path: ["taskId"], equals: task } } });
}

describe("admin task reverify service (real DB, canonical verify mocked)", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${prefix}-owner`, phone: `${prefix}-owner` } });
    ownerId = owner.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: `${prefix}-pet`, name: "重验宠物", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;

    const order = await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS" } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId: ownerId } });
    visitId = visit.id;
    const task = await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["BEFORE"], verificationQuestions: [] } });
    taskId = task.id;

    const otherOrder = await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS" } });
    otherOrderId = otherOrder.id;
    const otherVisit = await prisma.visitV13.create({ data: { orderId: otherOrderId, sitterId: ownerId } });
    otherVisitId = otherVisit.id;
    const otherTask = await prisma.taskV13.create({ data: { orderId: otherOrderId, visitId: otherVisitId, contractVersion: 1, code: "walk", title: "遛弯", instruction: "遛弯 20 分钟", requiredEvidence: [], verificationQuestions: [] } });
    otherTaskId = otherTask.id;

    const superAdmin = await prisma.adminAccount.create({ data: { username: `${prefix}-super`, passwordHash: "x", displayName: "Super", role: "SUPER", status: "ACTIVE" } });
    superAdminId = superAdmin.id;
    const reviewer = await prisma.adminAccount.create({ data: { username: `${prefix}-reviewer`, passwordHash: "x", displayName: "Reviewer", role: "REVIEWER", status: "ACTIVE" } });
    reviewerAdminId = reviewer.id;
    const disabled = await prisma.adminAccount.create({ data: { username: `${prefix}-disabled`, passwordHash: "x", displayName: "Disabled", role: "SUPER", status: "DISABLED" } });
    disabledAdminId = disabled.id;
  });

  beforeEach(() => {
    verifyMock.mockReset();
  });

  it("denies read for a REVIEWER role", async () => {
    await expect(readAdminTaskReverify(reviewerAdminId, orderId, taskId)).rejects.toBeInstanceOf(AdminAuthError);
  });

  it("denies read for a DISABLED admin", async () => {
    await expect(readAdminTaskReverify(disabledAdminId, orderId, taskId)).rejects.toBeInstanceOf(AdminAuthError);
  });

  it("rejects a task/order pair that does not exist", async () => {
    await expect(readAdminTaskReverify(superAdminId, otherOrderId, taskId)).rejects.toBeInstanceOf(V5ApiError);
  });

  it("blocks reverify when task is HUMAN_CONFIRMED and restores the field afterwards", async () => {
    await prisma.taskV13.update({ where: { id: taskId }, data: { fulfillmentState: "HUMAN_CONFIRMED" } });
    try {
      const read = await readAdminTaskReverify(superAdminId, orderId, taskId);
      expect(read.canReverify).toBe(false);
      expect(read.blockedReason).toContain("主人已确认");
      await expect(executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: "后台补验", requestKey: nextKey("hc") })).rejects.toBeInstanceOf(V5ApiError);
      expect(verifyMock).not.toHaveBeenCalled();
    } finally {
      await prisma.taskV13.update({ where: { id: taskId }, data: { fulfillmentState: "SELF_REPORTED" } });
    }
  });

  it("blocks reverify when order is COMPLETED, then succeeds after order returns to IN_PROGRESS", async () => {
    await prisma.order.update({ where: { id: orderId }, data: { status: "COMPLETED" } });
    try {
      const read = await readAdminTaskReverify(superAdminId, orderId, taskId);
      expect(read.canReverify).toBe(false);
      expect(read.blockedReason).toBeTruthy();
      await expect(executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: "后台补验", requestKey: nextKey("ended") })).rejects.toBeInstanceOf(V5ApiError);
      expect(verifyMock).not.toHaveBeenCalled();
    } finally {
      await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    }
  });

  it("succeeds: returns actual mock verification, durable SUCCEEDED job, real admin audit reason", async () => {
    const verification = fakeVerification(`${prefix}-v-success`, 1, "EVIDENCE_SUPPORTED", "ok");
    verifyMock.mockResolvedValueOnce(verification);
    const reason = `${prefix} 人工补验成功`;
    const res = await executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason, requestKey: nextKey("ok") });
    expect(res.replay).toBe(false);
    expect(res.verification).toMatchObject({ id: verification.id, version: 1, fulfillmentState: "EVIDENCE_SUPPORTED" });
    const job = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: res.jobId } });
    expect(job.status).toBe("SUCCEEDED");
    const logs = await prisma.adminActionLog.findMany({ where: { adminId: superAdminId, action: "TASK_REVERIFY_COMPLETED", targetId: taskId } });
    const matched = logs.find(l => JSON.stringify(l.detail).includes(reason) && JSON.stringify(l.detail).includes(res.jobId));
    expect(matched).toBeTruthy();
    expect(verifyMock).toHaveBeenCalledTimes(1);
  });

  it("replaying the same client key performs one canonical call and keeps one completed log", async () => {
    verifyMock.mockResolvedValueOnce(fakeVerification(`${prefix}-v-replay`, 2, "EVIDENCE_SUPPORTED", null));
    const key = nextKey("replay");
    const first = await executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: `${prefix} 重放验证`, requestKey: key });
    const second = await executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: `${prefix} 重放验证`, requestKey: key });
    expect(second.replay).toBe(true);
    expect(second.jobId).toBe(first.jobId);
    expect(second.verification.id).toBe(first.verification.id);
    expect(verifyMock).toHaveBeenCalledTimes(1);
    const jobs = await prisma.dataMaintenanceJob.findMany({ where: { createdByAdminId: superAdminId, input: { path: ["clientKey"], equals: key } } });
    expect(jobs).toHaveLength(1);
    const completed = await prisma.adminActionLog.count({ where: { adminId: superAdminId, action: "TASK_REVERIFY_COMPLETED", targetId: taskId, detail: { path: ["jobId"], equals: first.jobId } } });
    const started = await prisma.adminActionLog.count({ where: { adminId: superAdminId, action: "TASK_REVERIFY_STARTED", targetId: taskId } });
    // exactly one STARTED for this key (one execute) regardless of total
    const startedForKey = (await prisma.adminActionLog.findMany({ where: { adminId: superAdminId, action: "TASK_REVERIFY_STARTED", targetId: taskId } })).filter(l => JSON.stringify(l.detail).includes(jobs[0].id));
    expect(startedForKey).toHaveLength(1);
    expect(completed).toBe(1);
    expect(started).toBeGreaterThanOrEqual(1);
  });

  it("changing reason with the same client key returns 409", async () => {
    verifyMock.mockResolvedValueOnce(fakeVerification(`${prefix}-v-conflict`, 3, "EVIDENCE_SUPPORTED", null));
    const key = nextKey("conflict");
    await executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: `${prefix} 原始原因`, requestKey: key });
    await expect(executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: `${prefix} 不同原因`, requestKey: key })).rejects.toMatchObject({ httpStatus: 409 });
    expect(verifyMock).toHaveBeenCalledTimes(1);
  });

  it("concurrent same-key calls: one canonical call, the other 409", async () => {
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    verifyMock.mockImplementationOnce(async () => {
      entered(); await barrier;
      return fakeVerification(`${prefix}-v-concurrent`, 4, "EVIDENCE_SUPPORTED", null);
    });
    const key = nextKey("concurrent");
    const payload = { adminId: superAdminId, orderId, taskId, reason: `${prefix} 并发重验`, requestKey: key };
    const p1 = executeAdminTaskReverify(payload);
    await started;
    try { await expect(executeAdminTaskReverify(payload)).rejects.toMatchObject({ httpStatus: 409 }); }
    finally { release(); }
    await p1;
    expect(verifyMock).toHaveBeenCalledTimes(1);
  });

  it("generic upstream failure marks job FAILED without leaking raw string, retry same payload succeeds with one job", async () => {
    verifyMock.mockRejectedValueOnce(new Error("internal-secret-xyz-should-not-leak"));
    const key = nextKey("retry");
    const payload = { adminId: superAdminId, orderId, taskId, reason: `${prefix} 失败后重试`, requestKey: key };
    await expect(executeAdminTaskReverify(payload)).rejects.toMatchObject({ code: "REVERIFY_FAILED" });
    const jobs = await prisma.dataMaintenanceJob.findMany({ where: { createdByAdminId: superAdminId, input: { path: ["clientKey"], equals: key } } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe("FAILED");
    expect(JSON.stringify(jobs[0].result)).not.toContain("internal-secret-xyz-should-not-leak");

    verifyMock.mockResolvedValueOnce(fakeVerification(`${prefix}-v-retried`, 5, "EVIDENCE_SUPPORTED", null));
    const retried = await executeAdminTaskReverify(payload);
    expect(retried.replay).toBe(false);
    expect(retried.verification.id).toBe(`${prefix}-v-retried`);
    const jobsAfter = await prisma.dataMaintenanceJob.findMany({ where: { createdByAdminId: superAdminId, input: { path: ["clientKey"], equals: key } } });
    expect(jobsAfter).toHaveLength(1);
    expect(jobsAfter[0].status).toBe("SUCCEEDED");
  });

  it("stale lease takeover: preview lease changes while mock awaits, old holder cannot write SUCCEEDED", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstBarrier = new Promise<void>(resolve => { releaseFirst = resolve; });
    const secondBarrier = new Promise<void>(resolve => { releaseSecond = resolve; });
    let enteredFirst!: () => void; let enteredSecond!: () => void;
    const startedFirst = new Promise<void>(resolve => { enteredFirst = resolve; });
    const startedSecond = new Promise<void>(resolve => { enteredSecond = resolve; });
    let callIndex = 0;
    verifyMock.mockImplementation(async () => {
      callIndex += 1;
      if (callIndex === 1) { enteredFirst(); await firstBarrier; return fakeVerification(`${prefix}-v-first`, 6, "EVIDENCE_SUPPORTED", null); }
      enteredSecond(); await secondBarrier;
      return fakeVerification(`${prefix}-v-second`, 7, "EVIDENCE_SUPPORTED", null);
    });
    const key = nextKey("stale");
    const payload = { adminId: superAdminId, orderId, taskId, reason: `${prefix} 过期接管`, requestKey: key };
    const p1 = executeAdminTaskReverify(payload);
    // wait until the first execution is in flight
    await startedFirst;
    const jobBefore = await prisma.dataMaintenanceJob.findFirstOrThrow({ where: { createdByAdminId: superAdminId, input: { path: ["clientKey"], equals: key } } });
    const leaseBefore = (jobBefore.preview as { lease?: string }).lease;
    // age the job so the lease looks expired
    await prisma.dataMaintenanceJob.update({ where: { id: jobBefore.id }, data: { updatedAt: new Date(Date.now() - 11 * 60 * 1000) } });

    const p2 = executeAdminTaskReverify(payload);
    // second becomes the new holder and mutates the preview lease
    await startedSecond;
    const jobAfter = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobBefore.id } });
    const leaseAfter = (jobAfter.preview as { lease?: string }).lease;
    expect(leaseAfter).toBeTruthy();
    expect(leaseAfter).not.toBe(leaseBefore);

    // old holder tries to complete but must fail to write SUCCEEDED
    releaseFirst();
    await expect(p1).rejects.toMatchObject({ httpStatus: 409 });
    releaseSecond();
    const finalResult = await p2;
    expect(finalResult.verification.id).toBe(`${prefix}-v-second`);
    const finalJob = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobBefore.id } });
    expect(finalJob.status).toBe("SUCCEEDED");
  });

  it("expired EXECUTING job can retry via same key", async () => {
    const key = nextKey("expired");
    verifyMock.mockRejectedValueOnce(new Error("boom-first"));
    const payload = { adminId: superAdminId, orderId, taskId, reason: `${prefix} 过期执行`, requestKey: key };
    await expect(executeAdminTaskReverify(payload)).rejects.toBeInstanceOf(V5ApiError);
    const job = await prisma.dataMaintenanceJob.findFirstOrThrow({ where: { createdByAdminId: superAdminId, input: { path: ["clientKey"], equals: key } } });
    // force it into aged EXECUTING state
    await prisma.dataMaintenanceJob.update({ where: { id: job.id }, data: { status: "EXECUTING", result: Prisma.DbNull, updatedAt: new Date(Date.now() - 11 * 60 * 1000) } });

    verifyMock.mockResolvedValueOnce(fakeVerification(`${prefix}-v-expired`, 8, "EVIDENCE_SUPPORTED", null));
    const retried = await executeAdminTaskReverify(payload);
    expect(retried.replay).toBe(false);
    expect(retried.verification.id).toBe(`${prefix}-v-expired`);
    const after = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("SUCCEEDED");
  });

  it("successful replay after order COMPLETED does not rerun canonical verification", async () => {
    verifyMock.mockResolvedValueOnce(fakeVerification(`${prefix}-v-done`, 9, "EVIDENCE_SUPPORTED", null));
    const key = nextKey("done");
    const payload = { adminId: superAdminId, orderId, taskId, reason: `${prefix} 完成后再重放`, requestKey: key };
    const first = await executeAdminTaskReverify(payload);
    await prisma.order.update({ where: { id: orderId }, data: { status: "COMPLETED" } });
    try {
      const replay = await executeAdminTaskReverify(payload);
      expect(replay.replay).toBe(true);
      expect(replay.jobId).toBe(first.jobId);
      expect(verifyMock).toHaveBeenCalledTimes(1);
    } finally {
      await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    }
  });

  it("capability history is scoped to creator + order/task even after >20 unrelated jobs", async () => {
    verifyMock.mockResolvedValueOnce(fakeVerification(`${prefix}-v-hist`, 10, "EVIDENCE_SUPPORTED", null));
    const key = nextKey("hist");
    const created = await executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: `${prefix} 历史范围`, requestKey: key });
    // create 25 unrelated jobs for same admin, different order/task
    const bulkInputs = Array.from({ length: 25 }, (_, i) => ({
      kind: KIND,
      status: "SUCCEEDED",
      createdByAdminId: superAdminId,
      requestKey: `${KIND}:${prefix}-unrelated-${i}`,
      preview: {},
      input: { orderId: otherOrderId, taskId: otherTaskId, reason: `${prefix} 无关 ${i}`, clientKey: `${prefix}-unrelated-${i}` },
    }));
    await prisma.dataMaintenanceJob.createMany({ data: bulkInputs });
    try {
      const minimumHistoryCount = Math.min(10, await jobCountFor(taskId, superAdminId));
      const read = await readAdminTaskReverify(superAdminId, orderId, taskId);
      expect(read.runs).toHaveLength(minimumHistoryCount);
      expect(read.runs.some(run => run.jobId === created.jobId && run.verificationId === `${prefix}-v-hist`)).toBe(true);
      const ids = read.runs.map(run => run.jobId);
      expect(await prisma.dataMaintenanceJob.count({ where: { id: { in: ids }, createdByAdminId: superAdminId, AND: [{ input: { path: ["orderId"], equals: orderId } }, { input: { path: ["taskId"], equals: taskId } }] } })).toBe(ids.length);
    } finally {
      await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: superAdminId, requestKey: { startsWith: `${KIND}:${prefix}-unrelated-` } } });
    }
  });

  it("read exposes retryKey for a FAILED job with sanitized error", async () => {
    verifyMock.mockRejectedValueOnce(new Error("opaque"));
    const key = nextKey("failread");
    await expect(executeAdminTaskReverify({ adminId: superAdminId, orderId, taskId, reason: `${prefix} 失败读取`, requestKey: key })).rejects.toBeInstanceOf(V5ApiError);
    const read = await readAdminTaskReverify(superAdminId, orderId, taskId);
    const failedRun = read.runs.find(r => r.status === "FAILED" && r.retryKey === key);
    expect(failedRun).toBeTruthy();
    expect(failedRun?.error).not.toContain("opaque");
  });
});

// Cleanup only our own records.
afterAll(async () => {
  if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  if (otherOrderId) await prisma.order.delete({ where: { id: otherOrderId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
  const adminIds = [superAdminId, reviewerAdminId, disabledAdminId].filter(Boolean);
  if (adminIds.length) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: { in: adminIds } } }).catch(() => undefined);
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: adminIds } } }).catch(() => undefined);
    await prisma.adminAccount.deleteMany({ where: { id: { in: adminIds } } }).catch(() => undefined);
  }
});
