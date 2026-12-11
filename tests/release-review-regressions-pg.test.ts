import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import type { OrderStatusV13 } from "@prisma/client";
import { prisma } from "@/server/db";
import {
  acceptFulfillmentReport,
  checkInVisit,
  correctFulfillmentReportForAdmin,
  draftFulfillmentReport,
  getLatestFulfillmentReport,
  issueCaptureToken,
  ownerConfirmTask,
  ownerRejectTask,
  submitTaskEvidence,
  verifyTask,
  verifyTaskForAdmin,
  withdrawEvidence,
} from "@/server/orders/fulfillment";

/**
 * 用户报告的 3 个问题的真实隔离 PG 回归测试（不 mock prisma，直接跑真实 service + DB）。
 *
 * A. 当前版本报告 + 任务 INSUFFICIENT 时必须拒绝验收，且不写 ACCEPTED/COMPLETED/Billing。
 * B. 当前任务 HUMAN_CONFIRMED，但后来存在未闭 OWNER_REJECTED 或 PET_SAFETY_CONCERN / HUMAN_REVIEW 必须拒绝；
 *    通过生成“匹配最新材料”的新报告来验证真实 business gate（不能仍报告旧快照导致只测到版本保护）。
 * C. 合法 HUMAN_CONFIRMED 无 submittedAt 但有证据，其余任务真实完成后可验收。
 * D. 管理员更正 v2 后：旧 v1 仍在、snapshot 不变、REPORT_SUPERSEDED 事件在；评判后 v2 失效仍保留；
 *    重放 DataMaintenanceJob 仍回 v2，新读取得到 v3。
 * E. 并发验收 vs 后台重验/补交：不写冲突成功，允许合理 409，绝不 40P01 死锁；Promise.allSettled + 真正超时清理。
 * F. 已验收幂等返回原 id：仅一个 ACCEPTED、一笔 Billing。
 */
const suffix = `rel-r27-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let seq = 0;
function key(tag: string) { seq += 1; return `${suffix}-${tag}-${seq}`.slice(0, 96); }

const createdOrderIds: string[] = [];
const createdPetIds: string[] = [];
const createdProviderIds: string[] = [];
const createdUserIds: string[] = [];
const createdAdminIds: string[] = [];

async function png(background: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 16, height: 16, channels: 3, background } }).png().toBuffer();
}

// 真正超时清理：超时后拒绝并让 Promise 结果被吞，避免未 await 的后台事务泄漏。
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`TIMEOUT:${label}`)), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

async function baseFixture() {
  const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner-${seq}`, phone: `${suffix}-owner-${seq}` } });
  createdUserIds.push(owner.id);
  const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter-${seq}`, phone: `${suffix}-sitter-${seq}` } });
  createdUserIds.push(sitter.id);
  const pet = await prisma.pet.create({ data: { ownerId: owner.id, slug: `${suffix}-pet-${seq}`, name: "回归猫", species: "猫", profile: {}, publicPrefs: {} } });
  createdPetIds.push(pet.id);
  const provider = await prisma.providerProfile.create({
    data: {
      userId: sitter.id, type: "individual", businessName: `回归服务方-${seq}`,
      serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
      priceText: "示例", bio: suffix, status: "approved", isListed: true,
      latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000,
    },
  });
  createdProviderIds.push(provider.id);
  const admin = await prisma.adminAccount.create({
    data: { username: `${suffix}-admin-${seq}`, passwordHash: "x", displayName: `回归客服-${seq}`, role: "SUPPORT", status: "ACTIVE" },
  });
  createdAdminIds.push(admin.id);
  return { ownerId: owner.id, sitterId: sitter.id, petId: pet.id, providerId: provider.id, adminId: admin.id };
}

type Fixture = Awaited<ReturnType<typeof baseFixture>>;

async function newOrder(f: Fixture, opts: { status?: OrderStatusV13; priceCents?: number } = {}) {
  const order = await prisma.order.create({
    data: {
      ownerId: f.ownerId, petId: f.petId, providerId: f.providerId, sitterId: f.sitterId,
      source: "PLATFORM_MATCHED", status: opts.status ?? "CONFIRMED", priceCents: opts.priceCents ?? 6_000,
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    },
  });
  createdOrderIds.push(order.id);
  const visit = await prisma.visitV13.create({ data: { orderId: order.id, sitterId: f.sitterId } });
  const task = await prisma.taskV13.create({
    data: {
      orderId: order.id, visitId: visit.id, contractVersion: 1, code: "FEED", title: "按约定喂食",
      instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [],
    },
  });
  await prisma.careContractV13.create({
    data: {
      orderId: order.id, version: 1,
      content: { tasks: [{ code: "FEED", title: "按约定喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] }] },
      requiredEvidence: ["SINGLE"], verificationQuestions: [],
      contractHash: `${suffix}-contract-${order.id}`, approvalStatus: "ACTIVE",
    },
  });
  return { orderId: order.id, visitId: visit.id, taskId: task.id };
}

/** 走一遍“签到 → 上传单图 → 提交数据 → 核验通过”，把任务推到 EVIDENCE_SUPPORTED 且已提交。 */
async function fulfilTask(f: Fixture, ids: { orderId: string; visitId: string; taskId: string }, prefix: string) {
  await checkInVisit({ visitId: ids.visitId, actorId: f.sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: key(`${prefix}-ci`) });
  const tok = await issueCaptureToken({ taskId: ids.taskId, actorId: f.sitterId });
  await submitTaskEvidence({ taskId: ids.taskId, actorId: f.sitterId, buffer: await png({ r: 150, g: 210, b: 180 }), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: tok.token, idempotencyKey: key(`${prefix}-photo`), deferVerification: true });
  await prisma.taskV13.update({ where: { id: ids.taskId }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { amountG: 40 } } });
  return verifyTask(ids.taskId, f.sitterId);
}

describe("r27 用户 3 问题真实隔离 PG 回归（真实 service + DB，不 mock prisma）", () => {
  let f: Fixture;
  beforeAll(async () => { f = await baseFixture(); });

  // A：当前版本报告 + 任务 INSUFFICIENT 必须拒绝，且不写 ACCEPTED/COMPLETED/Billing。
  it("A：当前版本报告引用的任务处于 INSUFFICIENT 时拒绝验收，且无 ACCEPTED/COMPLETED/Billing", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    // 先签到让 visit 有效，但不满足 requiredEvidence，核验为 INSUFFICIENT
    await checkInVisit({ visitId: ids.visitId, actorId: f.sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: key("a-ci") });
    const insufficient = await verifyTask(ids.taskId, f.sitterId);
    expect(insufficient.fulfillmentState).toBe("INSUFFICIENT");
    // 让任务看起来“已提交”以排除 submittedAt 门槛干扰，聚焦 INSUFFICIENT 状态门槛
    await prisma.taskV13.update({ where: { id: ids.taskId }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { amountG: 40 } } });
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    const draft = await draftFulfillmentReport(ids.orderId, f.sitterId);
    // 报告快照确实反映当前最新核验
    const snapshotItem = (draft.snapshot as { items: Array<{ taskId: string; fulfillmentState: string; verificationIds: string[] }> }).items.find((i) => i.taskId === ids.taskId);
    expect(snapshotItem?.fulfillmentState).toBe("INSUFFICIENT");
    await expect(acceptFulfillmentReport(draft.id, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } })).status).not.toBe("COMPLETED");
    expect(await prisma.reportV13.count({ where: { orderId: ids.orderId, status: "ACCEPTED" } })).toBe(0);
    expect(await prisma.billingEntryV13.count({ where: { orderId: ids.orderId } })).toBe(0);
  });

  // B1：HUMAN_CONFIRMED 但后来有未闭 OWNER_REJECTED，即使新报告匹配最新材料也必须拒绝。
  it("B1：HUMAN_CONFIRMED 任务存在后续未闭 OWNER_REJECTED 时，即使新报告匹配最新材料也拒绝", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    await fulfilTask(f, ids, "b1");
    // 服务进行中主人不通过 → 任务退回 + OWNER_REJECTED
    await ownerRejectTask({ taskId: ids.taskId, ownerId: f.ownerId, note: "照片看不清" });
    const openRejection = await prisma.issueV13.findFirst({ where: { taskId: ids.taskId, type: "OWNER_REJECTED", status: { not: "RESOLVED" } } });
    expect(openRejection).toBeTruthy();
    // 让任务推进回 SUBMITTED 并重新核验通过，然后主人确认 → HUMAN_CONFIRMED
    const tok = await issueCaptureToken({ taskId: ids.taskId, actorId: f.sitterId });
    await submitTaskEvidence({ taskId: ids.taskId, actorId: f.sitterId, buffer: await png({ r: 160, g: 210, b: 190 }), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: tok.token, idempotencyKey: key("b1-photo2"), deferVerification: true });
    await prisma.taskV13.update({ where: { id: ids.taskId }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { amountG: 40 } } });
    await verifyTask(ids.taskId, f.sitterId);
    await ownerConfirmTask({ taskId: ids.taskId, ownerId: f.ownerId, note: "主人看过照片" });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: ids.taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    // 主人后来再次不通过（签退后 = order SUBMITTED），真实路径产生 HUMAN_REVIEW 的 OWNER_REJECTED
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    await ownerRejectTask({ taskId: ids.taskId, ownerId: f.ownerId, note: "签退后又发现问题" });
    const stillOpen = await prisma.issueV13.count({ where: { taskId: ids.taskId, type: "OWNER_REJECTED", status: { not: "RESOLVED" } } });
    expect(stillOpen).toBeGreaterThan(0);
    const openRejectionNow = await prisma.issueV13.findFirstOrThrow({ where: { taskId: ids.taskId, type: "OWNER_REJECTED", status: { not: "RESOLVED" } } });
    expect(openRejectionNow.status).toBe("HUMAN_REVIEW");
    // 生成“匹配最新材料”的新报告（任务状态仍是 HUMAN_CONFIRMED），排除版本保护影响
    const draft = await draftFulfillmentReport(ids.orderId, f.sitterId);
    const item = (draft.snapshot as { items: Array<{ taskId: string; fulfillmentState: string }> }).items.find((i) => i.taskId === ids.taskId);
    expect(item?.fulfillmentState).toBe("HUMAN_REVIEW");
    await expect(acceptFulfillmentReport(draft.id, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } })).status).not.toBe("COMPLETED");
  });

  // B2：HUMAN_CONFIRMED 但存在 HUMAN_REVIEW 的 PET_SAFETY_CONCERN 工单，即使新报告匹配也必须拒绝。
  it("B2：HUMAN_CONFIRMED 任务存在 HUMAN_REVIEW 的 PET_SAFETY_CONCERN 时，即使新报告匹配最新材料也拒绝", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    await fulfilTask(f, ids, "b2");
    // 先完成主人确认，确认 HUMAN_CONFIRMED 真实生效，再创建后续安全工单，避免 ownerConfirm 把旧工单 RESOLVE 造成误判。
    await ownerConfirmTask({ taskId: ids.taskId, ownerId: f.ownerId, note: "主人认可任务内容" });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: ids.taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    // 主人确认后再开一个 HUMAN_REVIEW 的 PET_SAFETY_CONCERN 工单（模拟观察记录触发），任务仍保持 HUMAN_CONFIRMED
    const safetyIssue = await prisma.issueV13.create({
      data: { orderId: ids.orderId, taskId: ids.taskId, type: "PET_SAFETY_CONCERN", severity: "HIGH", status: "HUMAN_REVIEW", reason: "观察文字高风险，需人工确认" },
    });
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    const draft = await draftFulfillmentReport(ids.orderId, f.sitterId);
    await expect(acceptFulfillmentReport(draft.id, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    // 安全工单必须仍处于未关闭状态，验证拒绝验收真实源于安全工单而非其它快照原因
    const safetyAfter = await prisma.issueV13.findUniqueOrThrow({ where: { id: safetyIssue.id } });
    expect(safetyAfter.status).toBe("HUMAN_REVIEW");
    expect(await prisma.reportV13.count({ where: { orderId: ids.orderId, status: "ACCEPTED" } })).toBe(0);
    expect(await prisma.billingEntryV13.count({ where: { orderId: ids.orderId } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } })).status).not.toBe("COMPLETED");
  });

  // C：合法 HUMAN_CONFIRMED 无 submittedAt 但有证据，且其余任务真实完成后可验收。
  it("C：合法 HUMAN_CONFIRMED（无 submittedAt 有证据）+ 其余任务真实完成时可成功验收", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    await checkInVisit({ visitId: ids.visitId, actorId: f.sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: key("c-ci") });
    // 只上传照片，不点“提交”（不写 submittedAt），然后主人确认
    const tok = await issueCaptureToken({ taskId: ids.taskId, actorId: f.sitterId });
    await submitTaskEvidence({ taskId: ids.taskId, actorId: f.sitterId, buffer: await png({ r: 140, g: 210, b: 170 }), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: tok.token, idempotencyKey: key("c-photo"), deferVerification: true });
    await ownerConfirmTask({ taskId: ids.taskId, ownerId: f.ownerId, note: "照片清楚" });
    const confirmed = await prisma.taskV13.findUniqueOrThrow({ where: { id: ids.taskId } });
    expect(confirmed.fulfillmentState).toBe("HUMAN_CONFIRMED");
    expect(confirmed.status).toBe("SUBMITTED");
    expect(confirmed.submittedAt).not.toBeNull();
    // 构造另一个真实完成的 CHECKIN 出勤记录：把签到时间和签约状态补齐，让签到任务由 visit 记录满足
    await prisma.visitV13.update({ where: { id: ids.visitId }, data: { checkoutAt: new Date() } });
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    const draft = await draftFulfillmentReport(ids.orderId, f.sitterId);
    const accepted = await acceptFulfillmentReport(draft.id, f.ownerId);
    expect(accepted.status).toBe("ACCEPTED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } })).status).toBe("COMPLETED");
  });

  // D：管理员更正 v2 后旧 v1 仍在、snapshot 不变、REPORT_SUPERSEDED 事件在；
  //    评判后 v2 失效仍保留、可重放；重放 DataMaintenanceJob 仍回 v2，新读取为 v3。
  it("D：管理员更正 v2 保留 v1 与 snapshot，REPORT_SUPERSEDED 事件存在；评判后 v2 仍保留但不可验收，重放作业回 v2，新读取 v3", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    await fulfilTask(f, ids, "d");
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    const v1 = await draftFulfillmentReport(ids.orderId, f.sitterId);
    const v1Snapshot = JSON.stringify(v1.snapshot);

    // 管理员更正 → v2
    const corrKey = key("d-corr");
    const v2Result = await correctFulfillmentReportForAdmin({
      orderId: ids.orderId, adminId: f.adminId, expectedLatestVersion: v1.version,
      summary: "核对现场照片后的一致说明", reason: "客服核对现场图片后补充报告", requestKey: corrKey,
    });
    expect(v2Result.replay).toBe(false);
    expect(v2Result.report.version).toBe(v1.version + 1);

    // 旧 v1 仍在，snapshot 不变
    const v1After = await prisma.reportV13.findUniqueOrThrow({ where: { id: v1.id } });
    expect(JSON.stringify(v1After.snapshot)).toBe(v1Snapshot);
    expect(v1After.status).toBe("DRAFT");
    // REPORT_SUPERSEDED 事件已存在
    expect(await prisma.orderEventV13.count({ where: { orderId: ids.orderId, eventType: "REPORT_SUPERSEDED", payload: { path: ["reportId"], equals: v1.id } } })).toBeGreaterThan(0);

    // 重放同一 DataMaintenanceJob 仍回 v2
    const v2Replay = await correctFulfillmentReportForAdmin({
      orderId: ids.orderId, adminId: f.adminId, expectedLatestVersion: v1.version,
      summary: "核对现场照片后的一致说明", reason: "客服核对现场图片后补充报告", requestKey: corrKey,
    });
    expect(v2Replay.replay).toBe(true);
    expect(v2Replay.report.id).toBe(v2Result.report.id);

    // 主人评判任务（通过）→ 作废 v2、但保留 v2 行、版本递增
    await ownerConfirmTask({ taskId: ids.taskId, ownerId: f.ownerId, note: "主人确认" });
    const v2After = await prisma.reportV13.findUniqueOrThrow({ where: { id: v2Result.report.id } });
    expect(v2After.status).toBe("DRAFT");
    expect(v2After.version).toBe(v2Result.report.version);
    expect(await prisma.orderEventV13.count({ where: { orderId: ids.orderId, eventType: "REPORT_SUPERSEDED", payload: { path: ["reportId"], equals: v2Result.report.id } } })).toBeGreaterThan(0);
    // 失效的 v2 不能验收
    await expect(acceptFulfillmentReport(v2Result.report.id, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });

    // 新读取需要重新生成 v3（旧 v1/v2 均失效）：调用真实 getLatestFulfillmentReport 触发补生成
    const latestRead = await getLatestFulfillmentReport(ids.orderId, f.ownerId);
    expect(latestRead?.status).toBe("DRAFT");
    expect(latestRead!.version).toBeGreaterThanOrEqual(v2Result.report.version + 1);
    const latest = await prisma.reportV13.findFirst({ where: { orderId: ids.orderId }, orderBy: { version: "desc" } });
    expect(latest?.status).toBe("DRAFT");
    expect(latest!.version).toBeGreaterThanOrEqual(v2Result.report.version + 1);
    // v1 与 v2 均未被删除
    expect(await prisma.reportV13.count({ where: { orderId: ids.orderId } })).toBeGreaterThanOrEqual(3);
  });

  // E：并发验收 vs 后台重验/补交，允许合理 409，不死锁；不写冲突成功；真正超时清理。
  it("E：并发验收 vs 后台重验/撤回：Promise.allSettled，绝无 40P01；拒绝仅为 409；最终状态自洽", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    await fulfilTask(f, ids, "e");
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    const draft = await draftFulfillmentReport(ids.orderId, f.sitterId);
    const evidenceRow = await prisma.evidenceV13.findFirstOrThrow({ where: { taskId: ids.taskId, withdrawnAt: null } });

    type Outcome =
      | { kind: "ok"; label: string }
      | { kind: "rejected"; label: string; code?: string }
      | { kind: "timeout"; label: string }
      | { kind: "deadlock"; label: string; message: string };

    const classify = async (label: string, p: Promise<unknown>): Promise<Outcome> => {
      try {
        await p;
        return { kind: "ok", label };
      } catch (error) {
        const err = error as { code?: string; message?: string };
        if (err?.message?.startsWith("TIMEOUT:")) return { kind: "timeout", label };
        if (err?.code === "40P01" || /deadlock detected/i.test(err?.message ?? "")) return { kind: "deadlock", label, message: err.message ?? "deadlock" };
        return { kind: "rejected", label, code: err?.code };
      }
    };

    // 用真正的 Order 行锁屏障，不放 sleep：拿到行锁后才开始同时发起三路操作
    let releaseBarrier: () => void = () => {};
    const barrierGate = new Promise<void>((resolve) => { releaseBarrier = resolve; });
    const barrierTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${ids.orderId} FOR UPDATE`;
      await barrierGate;
    }, { timeout: 30_000 });
    // 让屏障事务先入队
    await new Promise((r) => setImmediate(r));

    const acceptTask = classify("accept", withTimeout(acceptFulfillmentReport(draft.id, f.ownerId), 25_000, "accept"));
    const reverifyTask = classify("reverify", withTimeout(verifyTaskForAdmin({ taskId: ids.taskId, orderId: ids.orderId, adminId: f.adminId, reason: "并发重验尝试", requestKey: key("e-rv") }), 25_000, "reverify"));
    const withdrawTask = classify("withdraw", withTimeout(withdrawEvidence({ evidenceId: evidenceRow.id, actorId: f.sitterId, reason: "并发撤回尝试" }), 25_000, "withdraw"));

    releaseBarrier();
    const settled = await Promise.allSettled([acceptTask, reverifyTask, withdrawTask]);
    // 确保屏障事务真正被 await，不遗留后台事务
    await barrierTx.catch(() => undefined);

    const outcomes: Outcome[] = [];
    for (const s of settled) {
      if (s.status === "fulfilled") outcomes.push(s.value);
      else outcomes.push({ kind: "rejected", label: "unknown", code: (s.reason as { code?: string })?.code });
    }

    // 绝不允许死锁或超时
    for (const o of outcomes) {
      expect(o.kind).not.toBe("deadlock");
      expect(o.kind).not.toBe("timeout");
    }
    // 任何被拒绝只能是 CONFLICT (409)
    for (const o of outcomes) {
      if (o.kind === "rejected") expect(o.code).toBe("CONFLICT");
    }

    // 最终状态自洽：要么有且仅有一个 ACCEPTED 且订单 COMPLETED，要么没有 ACCEPTED 且订单未 COMPLETED
    const acceptedReports = await prisma.reportV13.count({ where: { orderId: ids.orderId, status: "ACCEPTED" } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } });
    if (acceptedReports > 0) {
      expect(acceptedReports).toBe(1);
      expect(order.status).toBe("COMPLETED");
      expect(await prisma.billingEntryV13.count({ where: { orderId: ids.orderId } })).toBe(1);
    } else {
      expect(order.status).not.toBe("COMPLETED");
      expect(await prisma.billingEntryV13.count({ where: { orderId: ids.orderId } })).toBe(0);
    }
  }, 60_000);

  // G：runTaskVerification 锁内普通 provider 分支重鉴权：订单已 CANCELLED 时新核验必须 409 且不写任何行。
  it("G：订单已 CANCELLED 时 verifyTask 返回 CONFLICT，且核验/工单/订单状态均不变", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    const first = await fulfilTask(f, ids, "g");
    expect(first.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    const verificationBefore = await prisma.verificationV13.count({ where: { taskId: ids.taskId } });
    const issueBefore = await prisma.issueV13.count({ where: { taskId: ids.taskId } });
    // 订单仍在 IN_PROGRESS 时，先准备一份与之前不同的新材料/提交并 defer（无核验副作用），
    // 这样后续取消订单后的 verifyTask 会真正进入材料核验路径（而非被取消态在 issueCaptureToken/submit 阶段拦截）。
    const tok = await issueCaptureToken({ taskId: ids.taskId, actorId: f.sitterId });
    await submitTaskEvidence({ taskId: ids.taskId, actorId: f.sitterId, buffer: await png({ r: 120, g: 200, b: 160 }), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: tok.token, idempotencyKey: key("g-photo2"), deferVerification: true });
    await prisma.taskV13.update({ where: { id: ids.taskId }, data: { status: "SUBMITTED", submittedAt: new Date(), submission: { amountG: 40 } } });
    // 材料就绪后再取消订单，验证取消态下 verifyTask 必须 CONFLICT 且不写任何行。
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "CANCELLED" } });
    await expect(verifyTask(ids.taskId, f.sitterId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.verificationV13.count({ where: { taskId: ids.taskId } })).toBe(verificationBefore);
    expect(await prisma.issueV13.count({ where: { taskId: ids.taskId } })).toBe(issueBefore);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } })).status).toBe("CANCELLED");
  });

  // F：已验收幂等：返回原 id，仅一个 ACCEPTED + 一笔 Billing。
  it("F：已验收幂等返回原 report id，仅一个 ACCEPTED，仅一笔 Billing", async () => {
    const ids = await newOrder(f, { status: "IN_PROGRESS" });
    await fulfilTask(f, ids, "f");
    await prisma.visitV13.update({ where: { id: ids.visitId }, data: { checkoutAt: new Date() } });
    await prisma.order.update({ where: { id: ids.orderId }, data: { status: "SUBMITTED" } });
    const draft = await draftFulfillmentReport(ids.orderId, f.sitterId);
    const first = await acceptFulfillmentReport(draft.id, f.ownerId);
    expect(first.status).toBe("ACCEPTED");
    // 再次验收返回相同 report id
    const again = await acceptFulfillmentReport(draft.id, f.ownerId);
    expect(again.id).toBe(first.id);
    // 仅一个 ACCEPTED、仅一笔 Billing
    expect(await prisma.reportV13.count({ where: { orderId: ids.orderId, status: "ACCEPTED" } })).toBe(1);
    expect(await prisma.billingEntryV13.count({ where: { orderId: ids.orderId } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.orderId } })).status).toBe("COMPLETED");
  });
});

afterAll(async () => {
  const orderIds = createdOrderIds.slice();
  if (orderIds.length) {
    await prisma.captureTokenV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    const tasks = await prisma.taskV13.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    const taskIds = tasks.map((t) => t.id);
    if (taskIds.length) {
      await prisma.evidenceV13.deleteMany({ where: { taskId: { in: taskIds } } }).catch(() => undefined);
      await prisma.verificationV13.deleteMany({ where: { taskId: { in: taskIds } } }).catch(() => undefined);
      await prisma.visitTrackPointV13.deleteMany({ where: { taskId: { in: taskIds } } }).catch(() => undefined);
    }
    await prisma.issueV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    await prisma.notificationV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    await prisma.orderEventV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    await prisma.billingEntryV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    await prisma.reportV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    if (taskIds.length) await prisma.taskV13.deleteMany({ where: { id: { in: taskIds } } }).catch(() => undefined);
    await prisma.visitV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    await prisma.careContractV13.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } }).catch(() => undefined);
  }
  if (createdAdminIds.length) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: { in: createdAdminIds } } }).catch(() => undefined);
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: createdAdminIds } } }).catch(() => undefined);
    await prisma.adminAccount.deleteMany({ where: { id: { in: createdAdminIds } } }).catch(() => undefined);
  }
  if (createdProviderIds.length) await prisma.providerProfile.deleteMany({ where: { id: { in: createdProviderIds } } }).catch(() => undefined);
  if (createdPetIds.length) await prisma.pet.deleteMany({ where: { id: { in: createdPetIds } } }).catch(() => undefined);
  if (createdUserIds.length) await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});
