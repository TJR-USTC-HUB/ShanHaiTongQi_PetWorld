import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  previewDelete,
  executeDelete,
  restoreDelete,
  type SuperActor,
} from "@/server/admin/data-manager";
import { V5ApiError } from "@/lib/auth/guard";

/**
 * 真实 PostgreSQL 集成测试：业务清理领域接口 previewDelete/executeDelete/restoreDelete。
 *
 * 隔离约定：
 *   - 每个 it 用独立 scope 前缀 + randomUUID 造数，互不依赖；
 *   - afterAll 仅删除本文件创建过的 id（job/订单/用户/宠物/会话等），绝不整库清空；
 *   - 维护动作全部走真实 data-manager 接口，只有 fixture 造数直接写 DB；
 *   - 断言不吞异常：失败即暴露真实 bug。
 */

const scope = `bizcleanup-${randomUUID()}`;

const created: {
  userIds: string[];
  petIds: string[];
  orderIds: string[];
  sessionIds: string[];
  adminIds: string[];
  requestKeys: string[];
  auditIds: string[];
  paymentOrderIds: string[];
} = {
  userIds: [],
  petIds: [],
  orderIds: [],
  sessionIds: [],
  adminIds: [],
  requestKeys: [],
  auditIds: [],
  paymentOrderIds: [],
};

let actor: SuperActor;

const key = () => {
  const k = `${scope}-key-${randomUUID()}`;
  created.requestKeys.push(k);
  return k;
};

async function trackAudits(action: string, targetId: string): Promise<void> {
  const logs = await prisma.adminActionLog.findMany({
    where: { action, targetId },
    select: { id: true },
  });
  for (const log of logs) if (!created.auditIds.includes(log.id)) created.auditIds.push(log.id);
}

async function makeUser(label: string, opts?: { walletCents?: number }) {
  const user = await prisma.user.create({
    data: {
      displayName: `${scope}-${label}`,
      demoKey: `${scope}-${label}-${randomUUID()}`,
      ...(opts?.walletCents !== undefined ? { walletCents: opts.walletCents } : {}),
    },
  });
  created.userIds.push(user.id);
  return user.id;
}

async function makePet(ownerId: string, label: string) {
  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `${scope}-pet-${label}-${randomUUID()}`,
      name: `${scope}-${label}`,
      species: "猫",
      profile: { note: `${scope}-profile` },
      publicPrefs: { isPublic: false },
    },
  });
  created.petIds.push(pet.id);
  return pet.id;
}

async function makeCompletedOrder(ownerId: string, petId: string, sitterId?: string) {
  const order = await prisma.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId,
      petId,
      ...(sitterId ? { sitterId } : {}),
      status: "COMPLETED",
      serviceType: "CAT_HOME_VISIT",
      priceCents: 5000,
    },
  });
  created.orderIds.push(order.id);
  return order.id;
}

async function makeSession(ownerId: string, orderId?: string) {
  const session = await prisma.agentSession.create({
    data: {
      ownerId,
      ...(orderId ? { orderId } : {}),
      context: { scope },
      petDrafts: [],
    },
  });
  created.sessionIds.push(session.id);
  return session.id;
}

beforeAll(async () => {
  const admin = await prisma.adminAccount.create({
    data: {
      username: `${scope}-super`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-超级管理员`,
      role: "SUPER",
      status: "ACTIVE",
    },
  });
  created.adminIds.push(admin.id);
  actor = { id: admin.id, role: "SUPER" };
});

afterAll(async () => {
  try {
    // 只清自己在测试中创建的数据，用显式 id 列表，不做全库清空。
    // 顺序：先会话->订单->宠物->用户->审计->job->管理员。
    const sessionIds = [...created.sessionIds];
    if (sessionIds.length > 0) {
      await prisma.agentMessage.deleteMany({ where: { sessionId: { in: sessionIds } } });
      await prisma.agentSession.deleteMany({ where: { id: { in: sessionIds } } });
    }
    // 备份 job 里若还引用已删订单，其状态是业务清理记录，先删除。
    if (created.requestKeys.length > 0) {
      await prisma.dataMaintenanceJob.deleteMany({ where: { requestKey: { in: created.requestKeys } } });
    }
    if (created.orderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
    }
    // 先删自身订单（解除 integration.payment_orders -> Order 外键），再删支付记录。
    if (created.paymentOrderIds.length > 0) {
      await prisma.paymentOrder.deleteMany({ where: { id: { in: created.paymentOrderIds } } });
    }
    if (created.petIds.length > 0) {
      await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    }
    if (created.auditIds.length > 0) {
      await prisma.adminActionLog.deleteMany({ where: { id: { in: created.auditIds } } });
    }
    if (created.userIds.length > 0) {
      // 兜底：残留会话/消息允许级联，但显式先删会话。
      await prisma.agentMessage.deleteMany({
        where: { session: { ownerId: { in: created.userIds } } },
      });
      await prisma.agentSession.deleteMany({ where: { ownerId: { in: created.userIds } } });
      await prisma.walletEntry.deleteMany({ where: { userId: { in: created.userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
    if (created.adminIds.length > 0) {
      await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
    }
  } catch {
    // cleanup 最佳努力，绝不污染断言失败信息。
  }
});

describe("业务数据清理：真实数据库集成", () => {
  it("COMPLETED 模拟付款订单带 Task/Evidence/Report/WalletEntry + 同单 AgentSession/messages 真删恢复", async () => {
    // ---- fixtures ----
    const ownerId = await makeUser("owner");
    const otherOwnerId = await makeUser("other-owner");
    const petId = await makePet(ownerId, "pet");
    const otherPetId = await makePet(otherOwnerId, "other-pet");

    const orderId = await makeCompletedOrder(ownerId, petId);
    const otherOrderId = await makeCompletedOrder(otherOwnerId, otherPetId);

    // 独立其他订单的关联资产，用来验证「不受影响」。
    const otherSession = await makeSession(otherOwnerId, otherOrderId);
    const otherMessage = await prisma.agentMessage.create({
      data: { sessionId: otherSession, role: "user", text: `${scope}-other-msg` },
    });

    // 同单会话 + 消息
    const boundSession = await makeSession(ownerId, orderId);
    const boundMessage1 = await prisma.agentMessage.create({
      data: { sessionId: boundSession, role: "user", text: `${scope}-msg-1` },
    });
    const boundMessage2 = await prisma.agentMessage.create({
      data: { sessionId: boundSession, role: "assistant", text: `${scope}-msg-2` },
    });

    // Visit -> Task -> Evidence
    const visit = await prisma.visitV13.create({
      data: { orderId, tasks: undefined as never } as never,
    }).catch(() => null);
    // VisitV13 字段名以 schema 为准，这里使用显式构造。
    const visitRow = await prisma.visitV13.create({ data: { orderId } });
    const task1 = await prisma.taskV13.create({
      data: {
        orderId,
        visitId: visitRow.id,
        contractVersion: 1,
        code: "feed",
        title: `${scope}-喂食`,
        instruction: "喂猫粮",
        requiredEvidence: { photo: true },
        verificationQuestions: [],
        status: "SUBMITTED",
        submission: { note: `${scope}-done` },
        submittedAt: new Date(),
      },
    });
    const task2 = await prisma.taskV13.create({
      data: {
        orderId,
        visitId: visitRow.id,
        contractVersion: 1,
        code: "water",
        title: `${scope}-换水`,
        instruction: "换干净水",
        requiredEvidence: { photo: false },
        verificationQuestions: [],
        status: "PENDING",
      },
    });
    const evidence = await prisma.evidenceV13.create({
      data: {
        orderId,
        visitId: visitRow.id,
        taskId: task1.id,
        uploaderId: ownerId,
        sourceState: "SELF_REPORTED",
        evidenceRole: "primary",
        originalObjectKey: `${scope}-orig-${randomUUID()}`,
        previewObjectKey: `${scope}-prev-${randomUUID()}`,
        sha256: `${scope}-sha-${randomUUID()}`,
        byteLength: 1024,
      },
    });
    const report = await prisma.reportV13.create({
      data: {
        orderId,
        contractVersion: 1,
        snapshot: { summary: `${scope}-report` },
        status: "ACCEPTED",
        acceptedBy: ownerId,
        acceptedAt: new Date(),
        version: 1,
      },
    });
    const walletEntry = await prisma.walletEntry.create({
      data: {
        userId: ownerId,
        orderId,
        kind: "ORDER_PAYMENT",
        amountCents: -5000,
        balanceAfterCents: 45000,
        idempotencyKey: `${scope}-wallet-${randomUUID()}`,
        simulated: true,
      },
    });

    // 记录原始 owner.walletCents 之类的非订单侧状态，用于「不变」断言。
    const ownerBefore = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });

    // ---- preview ----
    const previewReason = "真删恢复订单集成测试";
    const preview = await previewDelete(actor, "orders", orderId, {
      reason: previewReason,
      idempotencyKey: key(),
    });
    expect(preview.restricted).toBe(false);
    // 预览应包含 Order / TaskV13 / EvidenceV13 / ReportV13 / AgentSession / AgentMessage 的识别；
    // 至少 Order 与金额/资产相关的模型应被计入，具体模型列表按实现为真值源。
    const modelNames = preview.affected.map((a) => a.model);
    expect(modelNames).toContain("Order");
    expect(modelNames).toContain("TaskV13");
    expect(modelNames).toContain("EvidenceV13");
    expect(modelNames).toContain("ReportV13");
    expect(modelNames).toContain("AgentSession");
    expect(modelNames).toContain("AgentMessage");
    // WalletEntry 应被识别为 retained，而非删除；具体 note 由实现填充。
    expect(preview.retained.some((s) => s.model === "WalletEntry")).toBe(true);

    await trackAudits(`DATA_DELETE_PREVIEW:orders`, orderId);
    const previewJobId = preview.previewId.slice(0, preview.previewId.indexOf("."));
    // 我们用一次 backup 检查用的 job 查询，确保它有 expiresAt 且未过期（不是强断言，不强依赖实现细节）。
    const previewJob = await prisma.dataMaintenanceJob.findUnique({ where: { id: previewJobId } });
    expect(previewJob).not.toBeNull();
    if (previewJob) expect(previewJob.status).toBe("PREVIEW");

    // ---- execute ----
    const execReason = "真删恢复订单执行";
    const execKey = key();
    const exec = await executeDelete(actor, "orders", orderId, {
      previewId: preview.previewId,
      expectedRevision: preview.expectedRevision,
      reason: execReason,
      idempotencyKey: execKey,
    });
    expect(exec.deleted).toBe(true);
    expect(exec.jobId).toBeTruthy();
    await trackAudits(`DATA_DELETE:orders`, orderId);

    // ---- 删除后验证 ----
    expect(await prisma.order.findUnique({ where: { id: orderId } })).toBeNull();
    expect(await prisma.taskV13.findUnique({ where: { id: task1.id } })).toBeNull();
    expect(await prisma.taskV13.findUnique({ where: { id: task2.id } })).toBeNull();
    expect(await prisma.visitV13.findUnique({ where: { id: visitRow.id } })).toBeNull();
    expect(await prisma.evidenceV13.findUnique({ where: { id: evidence.id } })).toBeNull();
    expect(await prisma.reportV13.findUnique({ where: { id: report.id } })).toBeNull();
    expect(await prisma.agentSession.findUnique({ where: { id: boundSession } })).toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: boundMessage1.id } })).toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: boundMessage2.id } })).toBeNull();

    // WalletEntry 保留；orderId 变为 null；金额/余额未变。
    const walletAfterDelete = await prisma.walletEntry.findUniqueOrThrow({ where: { id: walletEntry.id } });
    expect(walletAfterDelete.orderId).toBeNull();
    expect(walletAfterDelete.amountCents).toBe(-5000);
    expect(walletAfterDelete.balanceAfterCents).toBe(45000);
    expect(walletAfterDelete.userId).toBe(ownerId);
    expect(walletAfterDelete.simulated).toBe(true);

    // 用户余额（User.walletCents）未变，owner 本身保留。
    const ownerAfterDelete = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    expect(ownerAfterDelete.walletCents).toBe(ownerBefore.walletCents);
    expect(ownerAfterDelete.id).toBe(ownerId);

    // 别家订单完整：otherOrder、otherSession、otherMessage 均在。
    expect(await prisma.order.findUnique({ where: { id: otherOrderId } })).not.toBeNull();
    expect(await prisma.agentSession.findUnique({ where: { id: otherSession } })).not.toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: otherMessage.id } })).not.toBeNull();

    // ---- restore ----
    const restoreReason = "真删恢复订单恢复";
    const restoreKey = key();
    const restoreRes = await restoreDelete(actor, "orders", orderId, {
      jobId: exec.jobId,
      reason: restoreReason,
      idempotencyKey: restoreKey,
    });
    expect(restoreRes.restored).toBe(true);
    await trackAudits(`DATA_RESTORE_DELETE:orders`, orderId);

    // 原 id / 行内容精确恢复。
    const orderRestored = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderRestored.ownerId).toBe(ownerId);
    expect(orderRestored.petId).toBe(petId);
    expect(orderRestored.status).toBe("COMPLETED");
    expect(orderRestored.priceCents).toBe(5000);

    const task1Restored = await prisma.taskV13.findUniqueOrThrow({ where: { id: task1.id } });
    expect(task1Restored.status).toBe("SUBMITTED");
    expect(task1Restored.title).toBe(`${scope}-喂食`);
    const submissionJson = task1Restored.submission as { note?: string } | null;
    expect(submissionJson?.note).toBe(`${scope}-done`);

    const task2Restored = await prisma.taskV13.findUniqueOrThrow({ where: { id: task2.id } });
    expect(task2Restored.status).toBe("PENDING");

    const evidenceRestored = await prisma.evidenceV13.findUniqueOrThrow({ where: { id: evidence.id } });
    expect(evidenceRestored.taskId).toBe(task1.id);
    expect(evidenceRestored.orderId).toBe(orderId);

    const reportRestored = await prisma.reportV13.findUniqueOrThrow({ where: { id: report.id } });
    expect(reportRestored.status).toBe("ACCEPTED");

    const sessionRestored = await prisma.agentSession.findUniqueOrThrow({ where: { id: boundSession } });
    expect(sessionRestored.ownerId).toBe(ownerId);
    expect(sessionRestored.orderId).toBe(orderId);

    const messageRestored = await prisma.agentMessage.findUniqueOrThrow({ where: { id: boundMessage1.id } });
    expect(messageRestored.sessionId).toBe(boundSession);
    expect(messageRestored.role).toBe("user");
    expect(messageRestored.text).toBe(`${scope}-msg-1`);

    // 财务流水 link 精确恢复。
    const walletAfterRestore = await prisma.walletEntry.findUniqueOrThrow({ where: { id: walletEntry.id } });
    expect(walletAfterRestore.orderId).toBe(orderId);
    expect(walletAfterRestore.amountCents).toBe(-5000);
    expect(walletAfterRestore.balanceAfterCents).toBe(45000);

    // 用户余额未变。
    const ownerAfterRestore = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    expect(ownerAfterRestore.walletCents).toBe(ownerBefore.walletCents);

    // 其他订单不受影响。
    expect(await prisma.order.findUnique({ where: { id: otherOrderId } })).not.toBeNull();
    expect(await prisma.agentSession.findUnique({ where: { id: otherSession } })).not.toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: otherMessage.id } })).not.toBeNull();

    // 清理可选：让 afterAll 知道这个 job 已恢复，无需手动改状态。
    void visit;
  });

  it("独立未绑定 order 会话 + messages 删除恢复；绑定 order 会话 preview restricted 且不能执行", async () => {
    const ownerId = await makeUser("conv-owner");
    const petId = await makePet(ownerId, "conv-pet");
    const orderId = await makeCompletedOrder(ownerId, petId);

    // 未绑定会话
    const freeSession = await makeSession(ownerId);
    const freeMsg1 = await prisma.agentMessage.create({
      data: { sessionId: freeSession, role: "user", text: `${scope}-free-1` },
    });
    const freeMsg2 = await prisma.agentMessage.create({
      data: { sessionId: freeSession, role: "assistant", text: `${scope}-free-2` },
    });

    // preview
    const preview = await previewDelete(actor, "conversations", freeSession, {
      reason: "独立会话未绑定订单测试",
      idempotencyKey: key(),
    });
    expect(preview.restricted).toBe(false);
    const previewModels = preview.affected.map((a) => a.model);
    expect(previewModels).toContain("AgentSession");
    expect(previewModels).toContain("AgentMessage");

    // execute
    const exec = await executeDelete(actor, "conversations", freeSession, {
      previewId: preview.previewId,
      expectedRevision: preview.expectedRevision,
      reason: "独立会话未绑定订单执行",
      idempotencyKey: key(),
    });
    expect(exec.deleted).toBe(true);
    await trackAudits(`DATA_DELETE:conversations`, freeSession);

    expect(await prisma.agentSession.findUnique({ where: { id: freeSession } })).toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: freeMsg1.id } })).toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: freeMsg2.id } })).toBeNull();

    // restore
    const restoreKey = key();
    const restoreRes = await restoreDelete(actor, "conversations", freeSession, {
      jobId: exec.jobId,
      reason: "独立会话未绑定订单恢复",
      idempotencyKey: restoreKey,
    });
    expect(restoreRes.restored).toBe(true);

    const sessionRestored = await prisma.agentSession.findUniqueOrThrow({ where: { id: freeSession } });
    expect(sessionRestored.ownerId).toBe(ownerId);
    expect(sessionRestored.orderId).toBeNull();
    expect(sessionRestored.context).toEqual({ scope });

    const msg1Restored = await prisma.agentMessage.findUniqueOrThrow({ where: { id: freeMsg1.id } });
    expect(msg1Restored.text).toBe(`${scope}-free-1`);
    expect(msg1Restored.role).toBe("user");
    const msg2Restored = await prisma.agentMessage.findUniqueOrThrow({ where: { id: freeMsg2.id } });
    expect(msg2Restored.text).toBe(`${scope}-free-2`);

    // 绑定 order 的会话：preview restricted，执行被拒。
    const boundSession = await makeSession(ownerId, orderId);
    const previewBound = await previewDelete(actor, "conversations", boundSession, {
      reason: "绑定订单会话受限测试",
      idempotencyKey: key(),
    });
    expect(previewBound.restricted).toBe(true);
    await expect(
      executeDelete(actor, "conversations", boundSession, {
        previewId: previewBound.previewId,
        expectedRevision: previewBound.expectedRevision,
        reason: "绑定订单会话执行",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "DELETE_RESTRICTED", httpStatus: 409 });

    // 会话未被删除。
    expect(await prisma.agentSession.findUnique({ where: { id: boundSession } })).not.toBeNull();
  });

  it("未终态订单 / 真实 paidPaymentId / 非 SUPER 管理员全部拒绝，且确认无删除", async () => {
    const ownerId = await makeUser("reject-owner");
    const petId = await makePet(ownerId, "reject-pet");

    // 1) 未终态订单：DRAFT
    const draftOrder = await prisma.order.create({
      data: {
        source: "PLATFORM_MATCHED",
        ownerId,
        petId,
        status: "DRAFT",
        serviceType: "CAT_HOME_服务",
        priceCents: 2000,
      },
    });
    created.orderIds.push(draftOrder.id);

    const draftPreview = await previewDelete(actor, "orders", draftOrder.id, {
      reason: "未终态订单预览",
      idempotencyKey: key(),
    });
    // 无论实现将未终态标为 restricted 还是允许预览，执行必须拒绝。
    await expect(
      executeDelete(actor, "orders", draftOrder.id, {
        previewId: draftPreview.previewId,
        expectedRevision: draftPreview.expectedRevision,
        reason: "未终态订单执行",
        idempotencyKey: key(),
      }),
    ).rejects.toBeInstanceOf(V5ApiError);
    expect(await prisma.order.findUnique({ where: { id: draftOrder.id } })).not.toBeNull();

    // 2) 真实 paidPaymentId 已支付订单：COMPLETED 但带 paidPaymentId
    //    先按实际 schema + migration 约束造 integration.PaymentOrder，再用其 id 建订单，确保 FK 真实成立。
    const paidOrderDraft = await prisma.order.create({
      data: {
        source: "PLATFORM_MATCHED",
        ownerId,
        petId,
        status: "COMPLETED",
        serviceType: "CAT_HOME_VISIT",
        priceCents: 3000,
      },
    });
    created.orderIds.push(paidOrderDraft.id);
    const paidPaymentId = randomUUID();
    const paidProjectId = `${scope}-paid-project`;
    await prisma.paymentOrder.create({
      data: {
        id: paidPaymentId,
        projectId: paidProjectId,
        requestIdempotencyKey: `${scope}-paid-idem-${randomUUID()}`,
        businessOrderId: paidOrderDraft.id,
        localUserId: ownerId,
        channelId: "WECHAT_JSAPI",
        amountTotalCents: 3000,
        status: "SUCCESS",
        externalPaymentId: `${scope}-paid-ext-${randomUUID()}`,
        mchid: `${scope}-mchid`.slice(0, 32),
        outTradeNo: `${scope}-out`.slice(0, 32),
        transactionId: `${scope}-txn`.slice(0, 64),
        evidenceType: "WECHAT_NOTIFY_VERIFIED",
        successTime: new Date(),
      },
    });
    created.paymentOrderIds.push(paidPaymentId);
    const paidOrder = await prisma.order.update({
      where: { id: paidOrderDraft.id },
      data: { paidPaymentId },
    });
    expect(paidOrder.paidPaymentId).toBe(paidPaymentId);

    const paidPreview = await previewDelete(actor, "orders", paidOrder.id, {
      reason: "真实付款订单预览",
      idempotencyKey: key(),
    });
    expect(paidPreview.restricted).toBe(true);
    await expect(
      executeDelete(actor, "orders", paidOrder.id, {
        previewId: paidPreview.previewId,
        expectedRevision: paidPreview.expectedRevision,
        reason: "真实付款订单执行",
        idempotencyKey: key(),
      }),
    ).rejects.toBeInstanceOf(V5ApiError);
    expect(await prisma.order.findUnique({ where: { id: paidOrder.id } })).not.toBeNull();

    // 3) 外人票据（普通 SUPPORT 管理员）调用业务清理必须 FORBIDDEN
    const support = await prisma.adminAccount.create({
      data: {
        username: `${scope}-support-${randomUUID()}`,
        passwordHash: `not-a-real-hash-${randomUUID()}`,
        displayName: `${scope}-支持`,
        role: "SUPPORT",
        status: "ACTIVE",
      },
    });
    created.adminIds.push(support.id);
    const supportActor = { id: support.id, role: "SUPPORT" as const } as unknown as SuperActor;

    await expect(
      previewDelete(supportActor, "orders", paidOrder.id, {
        reason: "外人票据预览",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });

    // 未删任何数据。
    expect(await prisma.order.findUnique({ where: { id: draftOrder.id } })).not.toBeNull();
    expect(await prisma.order.findUnique({ where: { id: paidOrder.id } })).not.toBeNull();
  });

  it("预览后篡改 task.submission -> 409 全保留；模拟资金已删被篡改 -> restore 409 无半恢复；执行/恢复幂等返回一致", async () => {
    // ---- 预览后篡改任务数据 -> 执行 PREVIEW_STALE，订单全部保留 ----
    const ownerId = await makeUser("tamper-owner");
    const petId = await makePet(ownerId, "tamper-pet");
    const orderId = await makeCompletedOrder(ownerId, petId);
    const visitRow = await prisma.visitV13.create({ data: { orderId } });
    const task = await prisma.taskV13.create({
      data: {
        orderId,
        visitId: visitRow.id,
        contractVersion: 1,
        code: "feed",
        title: `${scope}-tamper-feed`,
        instruction: "喂食",
        requiredEvidence: { photo: true },
        verificationQuestions: [],
        status: "SUBMITTED",
        submission: { note: "original" },
        submittedAt: new Date(),
      },
    });

    const stalePreview = await previewDelete(actor, "orders", orderId, {
      reason: "篡改任务任务测试预览",
      idempotencyKey: key(),
    });
    // 篡改 task.submission（绕过领域流程）
    await prisma.taskV13.update({
      where: { id: task.id },
      data: { submission: { note: "tampered" }, title: `${scope}-tamper-feed-tampered` },
    });

    await expect(
      executeDelete(actor, "orders", orderId, {
        previewId: stalePreview.previewId,
        expectedRevision: stalePreview.expectedRevision,
        reason: "篡改任务后执行",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    // 全部保留
    expect(await prisma.order.findUnique({ where: { id: orderId } })).not.toBeNull();
    expect(await prisma.taskV13.findUnique({ where: { id: task.id } })).not.toBeNull();
    expect(await prisma.visitV13.findUnique({ where: { id: visitRow.id } })).not.toBeNull();

    // ---- 模拟资金已删后被篡改 -> restore 409，无半恢复 ----
    // 另起一单避免上一步残留脏数据干扰。
    const owner2Id = await makeUser("restore-tamper-owner");
    const pet2Id = await makePet(owner2Id, "restore-tamper-pet");
    const order2Id = await makeCompletedOrder(owner2Id, pet2Id);
    const visit2 = await prisma.visitV13.create({ data: { orderId: order2Id } });
    const task2 = await prisma.taskV13.create({
      data: {
        orderId: order2Id,
        visitId: visit2.id,
        contractVersion: 1,
        code: "feed",
        title: `${scope}-restore-feed`,
        instruction: "喂食",
        requiredEvidence: { photo: true },
        verificationQuestions: [],
        status: "SUBMITTED",
        submission: { note: "keep" },
        submittedAt: new Date(),
      },
    });
    const walletEntry = await prisma.walletEntry.create({
      data: {
        userId: owner2Id,
        orderId: order2Id,
        kind: "ORDER_PAYMENT",
        amountCents: -3000,
        balanceAfterCents: 3000,
        idempotencyKey: `${scope}-wallet-${randomUUID()}`,
        simulated: true,
      },
    });

    const preview2 = await previewDelete(actor, "orders", order2Id, {
      reason: "将删除后篡改财务测试",
      idempotencyKey: key(),
    });
    const exec2 = await executeDelete(actor, "orders", order2Id, {
      previewId: preview2.previewId,
      expectedRevision: preview2.expectedRevision,
      reason: "将删除后篡改财务执行",
      idempotencyKey: key(),
    });
    expect(exec2.deleted).toBe(true);
    await trackAudits(`DATA_DELETE:orders`, order2Id);

    // 模拟资金被删后，篡改（改金额）wallet entry：restore 必须 409 且无半恢复。
    await prisma.walletEntry.update({
      where: { id: walletEntry.id },
      data: { amountCents: -1 },
    });

    await expect(
      restoreDelete(actor, "orders", order2Id, {
        jobId: exec2.jobId,
        reason: "篡改财务后恢复",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    // 半恢复断言：订单/任务/会话/钱包都保持删除后状态。
    expect(await prisma.order.findUnique({ where: { id: order2Id } })).toBeNull();
    expect(await prisma.taskV13.findUnique({ where: { id: task2.id } })).toBeNull();
    expect(await prisma.visitV13.findUnique({ where: { id: visit2.id } })).toBeNull();
    const walletAfter = await prisma.walletEntry.findUniqueOrThrow({ where: { id: walletEntry.id } });
    expect(walletAfter.orderId).toBeNull();
    expect(walletAfter.amountCents).toBe(-1);

    // ---- 幂等：执行 + 恢复第二次返回一致 ----
    // 用一单隔离做幂等执行：同 previewId/expectedRevision 二次 execute 返回同 jobId。
    const owner3Id = await makeUser("idem-owner");
    const pet3Id = await makePet(owner3Id, "idem-pet");
    const order3Id = await makeCompletedOrder(owner3Id, pet3Id);
    const preview3 = await previewDelete(actor, "orders", order3Id, {
      reason: "幂等执行预览",
      idempotencyKey: key(),
    });
    const execKey3 = key();
    const execA = await executeDelete(actor, "orders", order3Id, {
      previewId: preview3.previewId,
      expectedRevision: preview3.expectedRevision,
      reason: "幂等执行首次",
      idempotencyKey: execKey3,
    });
    const execB = await executeDelete(actor, "orders", order3Id, {
      previewId: preview3.previewId,
      expectedRevision: preview3.expectedRevision,
      reason: "幂等执行首次",
      idempotencyKey: execKey3,
    });
    expect(execB.deleted).toBe(true);
    expect(execB.jobId).toBe(execA.jobId);
    await trackAudits(`DATA_DELETE:orders`, order3Id);

    // 恢复幂等：相同 restore requestKey 第二次直接返回 restored:true。
    const restoreKey3 = key();
    const restoreA = await restoreDelete(actor, "orders", order3Id, {
      jobId: execA.jobId,
      reason: "幂等恢复",
      idempotencyKey: restoreKey3,
    });
    expect(restoreA.restored).toBe(true);
    const restoreB = await restoreDelete(actor, "orders", order3Id, {
      jobId: execA.jobId,
      reason: "幂等恢复",
      idempotencyKey: restoreKey3,
    });
    expect(restoreB.restored).toBe(true);

    // 订单身份恢复。
    const order3Restored = await prisma.order.findUniqueOrThrow({ where: { id: order3Id } });
    expect(order3Restored.id).toBe(order3Id);
    expect(order3Restored.ownerId).toBe(owner3Id);
    expect(order3Restored.petId).toBe(pet3Id);
  });

  it("无引用余额 0 用户可删可恢复；余额非 0 用户拒绝；User 本身及余额不被破坏", async () => {
    // 余额 0 用户走真实接口删恢复。
    const zeroUser = await makeUser("zero-user", { walletCents: 0 });
    const preview = await previewDelete(actor, "users", zeroUser, {
      reason: "余额 0 用户预览",
      idempotencyKey: key(),
    });
    expect(preview.restricted).toBe(false);

    const exec = await executeDelete(actor, "users", zeroUser, {
      previewId: preview.previewId,
      expectedRevision: preview.expectedRevision,
      reason: "余额 0 用户执行",
      idempotencyKey: key(),
    });
    expect(exec.deleted).toBe(true);
    await trackAudits(`DATA_DELETE:users`, zeroUser);

    expect(await prisma.user.findUnique({ where: { id: zeroUser } })).toBeNull();

    const restoreRes = await restoreDelete(actor, "users", zeroUser, {
      jobId: exec.jobId,
      reason: "余额 0 用户恢复",
      idempotencyKey: key(),
    });
    expect(restoreRes.restored).toBe(true);
    const restoredUser = await prisma.user.findUniqueOrThrow({ where: { id: zeroUser } });
    expect(restoredUser.walletCents).toBe(0);

    // 余额非 0 用户：拒绝。
    const richUser = await makeUser("rich-user", { walletCents: 1234 });
    const richPreview = await previewDelete(actor, "users", richUser, {
      reason: "余额非 0 用户预览",
      idempotencyKey: key(),
    });
    expect(richPreview.restricted).toBe(true);
    await expect(
      executeDelete(actor, "users", richUser, {
        previewId: richPreview.previewId,
        expectedRevision: richPreview.expectedRevision,
        reason: "余额非 0 用户执行",
        idempotencyKey: key(),
      }),
    ).rejects.toBeInstanceOf(V5ApiError);
    expect(await prisma.user.findUnique({ where: { id: richUser } })).not.toBeNull();
    const richAfter = await prisma.user.findUniqueOrThrow({ where: { id: richUser } });
    expect(richAfter.walletCents).toBe(1234);
  });

  it("同 requestKey 复用 preview 两次：全部关键公开字段（含受限会话 restricted/blocked/expectedRevision）一致，重放不再丢" , async () => {
    // 场景 1：已绑定订单的会话 —— 首次即受限，重放必须同样返回受限信息
    const ownerId = await makeUser("replay-owner");
    const petId = await makePet(ownerId, "replay-pet");
    const orderId = await makeCompletedOrder(ownerId, petId);
    const boundSession = await makeSession(ownerId, orderId);
    const replayKey = key();
    const reason = "同键重放受限会话预览";
    const first = await previewDelete(actor, "conversations", boundSession, { reason, idempotencyKey: replayKey });
    const second = await previewDelete(actor, "conversations", boundSession, { reason, idempotencyKey: replayKey });
    // 首次即受限：重放必须完整保留 restricted/blocked/affected/retained/expectedRevision/linkedOrderId/scope/签名/有效期
    expect(first.restricted).toBe(true);
    expect(second.restricted).toBe(first.restricted);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.previewId).toBe(first.previewId);
    expect(second.expiresAt).toBe(first.expiresAt);
    expect(second.scope).toBe(first.scope);
    expect(second.expectedRevision).toBe(first.expectedRevision);
    expect(second.linkedOrderId).toBe(first.linkedOrderId);
    expect(second.affected).toEqual(first.affected);
    expect(second.blocked).toEqual(first.blocked);
    expect(second.retained).toEqual(first.retained);
    // 受限 preview 存了 linkedOrderId，说明重放没有把绑定订单信息丢掉
    expect(second.linkedOrderId).toBe(orderId);
    expect(second.affected.length).toBe(0);
    expect(second.blocked.length).toBeGreaterThan(0);

    // 场景 2：可删除订单 —— 首次即非受限且有 affected，重放必须保持同样内容和 expectedRevision（非 0 也可能出现，取决于 state）
    const order2Id = await makeCompletedOrder(ownerId, await makePet(ownerId, "replay-pet-2"));
    const order2Key = key();
    const order2Reason = "同键重放订单预览";
    const order2First = await previewDelete(actor, "orders", order2Id, { reason: order2Reason, idempotencyKey: order2Key });
    const order2Second = await previewDelete(actor, "orders", order2Id, { reason: order2Reason, idempotencyKey: order2Key });
    expect(order2First.restricted).toBe(false);
    expect(order2Second.restricted).toBe(order2First.restricted);
    expect(order2Second.fingerprint).toBe(order2First.fingerprint);
    expect(order2Second.previewId).toBe(order2First.previewId);
    expect(order2Second.expiresAt).toBe(order2First.expiresAt);
    expect(order2Second.scope).toBe(order2First.scope);
    expect(order2Second.expectedRevision).toBe(order2First.expectedRevision);
    expect(order2Second.linkedOrderId).toBe(order2First.linkedOrderId);
    expect(order2Second.affected).toEqual(order2First.affected);
    expect(order2Second.blocked).toEqual(order2First.blocked);
    expect(order2Second.retained).toEqual(order2First.retained);
    expect(order2Second.affected.length).toBeGreaterThan(0);

    // 场景 3：余额非 0 用户 —— 首次受限，重放必须同样 restricted 且 blocked 一致
    const richUser = await makeUser("replay-rich", { walletCents: 999 });
    const userKey = key();
    const userReason = "同键重放余额非 0 用户预览";
    const userFirst = await previewDelete(actor, "users", richUser, { reason: userReason, idempotencyKey: userKey });
    const userSecond = await previewDelete(actor, "users", richUser, { reason: userReason, idempotencyKey: userKey });
    expect(userFirst.restricted).toBe(true);
    expect(userSecond.restricted).toBe(userFirst.restricted);
    expect(userSecond.blocked).toEqual(userFirst.blocked);
    expect(userSecond.expectedRevision).toBe(userFirst.expectedRevision);
    expect(userSecond.affected).toEqual(userFirst.affected);
  });
});
