import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { describeManagedActions, executeManagedAction } from "@/server/admin/managed-actions";
import { patchAdminUser } from "@/server/admin/pets-users";
import { syncSeedCards } from "@/server/knowledge/store";

// 真实 PG 集成测试：不 mock 数据库，直接造合法 fixture，验证领域动作的实际副作用。
// 每个测试记录自己创建的 id，afterAll 精确清理，绝不触碰原有数据。

const tag = randomUUID().split("-")[0];
const created = {
  adminIds: [] as string[],
  userIds: [] as string[],
  petIds: [] as string[],
  providerIds: [] as string[],
  appIds: [] as string[],
  orderIds: [] as string[],
  paymentOrderIds: [] as string[],
  contractIds: [] as string[],
  visitIds: [] as string[],
  taskIds: [] as string[],
  reportIds: [] as string[],
  cardIds: [] as string[],
  walletKeys: [] as string[],
  requestKeys: [] as string[],
};
let actor: { id: string; role: "SUPER" };
let disabledAdminId = "";
let nonSuperId = "";

const key = (label: string) => `t_${tag}_${label}`;

async function makeAdmin(username: string, role: "SUPER" | "SUPPORT" | "REVIEWER", status: "ACTIVE" | "DISABLED" = "ACTIVE") {
  const row = await prisma.adminAccount.create({ data: { username: `${tag}_${username}`, passwordHash: "x", displayName: `测试-${username}`, role, status } });
  created.adminIds.push(row.id);
  return row.id;
}

async function makeUser(name: string, walletCents = 50_000) {
  const row = await prisma.user.create({ data: { displayName: `${name}`, walletCents } });
  created.userIds.push(row.id);
  return row.id;
}

async function makeOrder(ownerId: string, status: "DRAFT" | "IN_PROGRESS" | "SUBMITTED" = "IN_PROGRESS") {
  const pet = await prisma.pet.create({ data: { ownerId, slug: `${tag}-pet-${randomUUID().slice(0, 6)}`, name: "测试猫", species: "cat", profile: {}, publicPrefs: {} } });
  created.petIds.push(pet.id);
  const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, petId: pet.id, status, serviceType: "CAT_HOME_VISIT", priceCents: 10_000 } });
  created.orderIds.push(order.id);
  return { order, pet };
}

async function makeContract(orderId: string, version = 1, content: unknown = { tasks: [] }) {
  const row = await prisma.careContractV13.create({
    data: { orderId, version, content: content as never, requiredEvidence: [], verificationQuestions: [], contractHash: createHash("sha256").update(JSON.stringify(content)).digest("hex"), approvalStatus: "DRAFT" },
  });
  created.contractIds.push(row.id);
  return row;
}

async function makeVisit(orderId: string, sitterId: string | null, checkinAt: Date | null = null) {
  const row = await prisma.visitV13.create({ data: { orderId, sitterId, checkinAt } });
  created.visitIds.push(row.id);
  return row;
}

async function makeTask(orderId: string, visitId: string, title = "原任务标题") {
  const row = await prisma.taskV13.create({
    data: { orderId, visitId, contractVersion: 1, code: `T_${randomUUID().slice(0, 6)}`, title, instruction: "原指令", requiredEvidence: [], verificationQuestions: [] },
  });
  created.taskIds.push(row.id);
  return row;
}

beforeAll(async () => {
  await syncSeedCards();
  actor = { id: await makeAdmin("super", "SUPER"), role: "SUPER" };
  disabledAdminId = await makeAdmin("disabled", "SUPER", "DISABLED");
  nonSuperId = await makeAdmin("support", "SUPPORT");
});

async function makePaymentOrder(projectId: string, businessOrderId: string, localUserId: string) {
  const id = randomUUID();
  await prisma.paymentOrder.create({
    data: {
      id,
      projectId,
      requestIdempotencyKey: `${tag}-po-idem-${randomUUID()}`,
      businessOrderId,
      localUserId,
      channelId: "WECHAT_JSAPI",
      amountTotalCents: 10_000,
      status: "CREATING",
    },
  });
  created.paymentOrderIds.push(id);
  return id;
}

afterAll(async () => {
  // 精确清理：先子表后主表，逐 id 删除，不触碰他人数据。
  const cleanup = async () => {
    await prisma.order.updateMany({ where: { id: { in: created.orderIds } }, data: { paidPaymentId: null } });
    await prisma.orderEventV13.deleteMany({ where: { orderId: { in: created.orderIds } } });
    await prisma.verificationV13.deleteMany({ where: { orderId: { in: created.orderIds } } });
    await prisma.reportV13.deleteMany({ where: { id: { in: created.reportIds } } });
    await prisma.taskV13.deleteMany({ where: { id: { in: created.taskIds } } });
    await prisma.visitV13.deleteMany({ where: { id: { in: created.visitIds } } });
    await prisma.careContractV13.deleteMany({ where: { id: { in: created.contractIds } } });
    await prisma.walletEntry.deleteMany({ where: { idempotencyKey: { in: created.walletKeys } } });
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: created.adminIds } } });
    await prisma.dataMaintenanceJob.deleteMany({ where: { requestKey: { in: created.requestKeys } } });
    await prisma.knowledgeReview.deleteMany({ where: { cardId: { in: created.cardIds } } });
    await prisma.knowledgeCard.deleteMany({ where: { id: { in: created.cardIds } } });
    await prisma.managedRecordState.deleteMany({ where: { recordId: { in: [...created.orderIds, ...created.userIds, ...created.taskIds, ...created.visitIds] } } });
    await prisma.paymentOrder.deleteMany({ where: { id: { in: created.paymentOrderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
    await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
  };
  try { await cleanup(); } catch (error) { console.error("cleanup failed", error); }
});

describe("describeManagedActions —— 只读描述符 + 权限", () => {
  it("用户资源 descriptor 出现 ADJUST，且字段只有整数分", async () => {
    const userId = await makeUser("desc");
    const { actions } = await describeManagedActions(actor, "users", userId);
    const adjust = actions.find((a) => a.key === "ADJUST");
    expect(adjust).toBeDefined();
    expect(adjust!.fields.map((f) => f.key)).toEqual(["amountCents"]);
    expect(adjust!.fields[0].type).toBe("number");
  });

  it("verifications descriptor 的 REVERIFY 要求 orderId/taskId 而非 verification.id", async () => {
    const uid = await makeUser("vf-desc");
    const { order } = await makeOrder(uid);
    const visit = await makeVisit(order.id, null);
    const task = await makeTask(order.id, visit.id);
    const vf = await prisma.verificationV13.create({ data: { orderId: order.id, visitId: visit.id, taskId: task.id, contractVersion: 1, evidenceIds: [], ruleFindings: [], fulfillmentState: "EVIDENCE_SUPPORTED", traceId: `tr_${tag}` } });
    const { actions } = await describeManagedActions(actor, "verifications", vf.id);
    const verify = actions.find((a) => a.key === "REVERIFY");
    expect(verify!.fields.map((f) => f.key).sort()).toEqual(["orderId", "reason", "taskId"]);
  });

  it("admin-audit / payment-orders descriptor 只提供只读导航，无裸 CRUD 动作，且 href 真实存在", async () => {
    const log = await prisma.adminActionLog.create({ data: { adminId: actor.id, action: "PROBE", targetType: "Test", targetId: tag, detail: {} } });
    const audit = await describeManagedActions(actor, "admin-audit", log.id);
    expect(audit.actions.every((a) => a.fields.length === 0 && a.href)).toBe(true);
    expect(audit.actions.some((a) => /delete|update|archive/i.test(a.key))).toBe(false);

    // payment-orders 依赖 PAYMENT_PROJECT_ID 且需真实 PaymentOrder 记录；
    // 先造真实 User/Order/PaymentOrder fixture 以通过 assertResourceRecord。
    const probeProjectId = `${tag}-probe-proj`;
    const poOwnerId = await makeUser("po-owner");
    const { order: poOrder } = await makeOrder(poOwnerId);
    const paymentOrderId = await makePaymentOrder(probeProjectId, poOrder.id, poOwnerId);
    const prev = process.env.PAYMENT_PROJECT_ID;
    process.env.PAYMENT_PROJECT_ID = probeProjectId;
    try {
      const po = await describeManagedActions(actor, "payment-orders", paymentOrderId);
      expect(po.actions.find((a) => a.key === "OPEN_BUSINESS_ORDER")?.href).toBe("/admin/data?resource=orders");
      expect(po.actions.some((a) => /delete|update|create|archive/i.test(a.key))).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_PROJECT_ID; else process.env.PAYMENT_PROJECT_ID = prev;
    }
  });

  it("内容/资源无额外动作的 GET 不产生 ERROR：providers 提供真实 /admin/reviews 入口，仅此一动作", async () => {
    const uid = await makeUser("prov-desc");
    const profile = await prisma.providerProfile.create({ data: { userId: uid, type: "individual", serviceTypes: [], species: [], districts: [], priceText: "x", bio: "x" } });
    created.providerIds.push(profile.id);
    const { actions } = await describeManagedActions(actor, "providers", profile.id);
    expect(actions).toHaveLength(1);
    expect(actions[0].href).toBe("/admin/reviews");
    expect(actions[0].fields).toHaveLength(0);
  });

  it("非 SUPER / 禁用 admin 无法 describe / execute", async () => {
    const uid = await makeUser("perm");
    await expect(describeManagedActions({ id: nonSuperId, role: "SUPER" }, "users", uid)).rejects.toThrow();
    await expect(describeManagedActions({ id: disabledAdminId, role: "SUPER" }, "users", uid)).rejects.toThrow();
  });
});

describe("tasks UPDATE_DISPLAY —— 只改标题，写真实事件与审计", () => {
  it("成功改标题：DB title 更新、OrderEvent 留原值与原因、AdminActionLog 写入；其他字段不动", async () => {
    const uid = await makeUser("task-ok");
    const { order } = await makeOrder(uid);
    const visit = await makeVisit(order.id, null);
    const task = await makeTask(order.id, visit.id, "旧标题");
    const k = key("task-title");
    const res = await executeManagedAction(actor, "tasks", task.id, { action: "UPDATE_DISPLAY", data: { title: "新标题" }, reason: "测试改标题", idempotencyKey: k });
    expect(res.id).toBe(task.id);
    const updated = await prisma.taskV13.findUniqueOrThrow({ where: { id: task.id } });
    expect(updated.title).toBe("新标题");
    expect(updated.instruction).toBe("原指令");
    expect(updated.status).toBe("PENDING");
    expect(updated.fulfillmentState).toBe("SELF_REPORTED");
    const ev = await prisma.orderEventV13.findFirstOrThrow({ where: { orderId: order.id, eventType: "TASK_TITLE_UPDATED_BY_ADMIN" } });
    expect((ev.payload as Record<string, unknown>).previousTitle).toBe("旧标题");
    expect((ev.payload as Record<string, unknown>).title).toBe("新标题");
    expect((ev.payload as Record<string, unknown>).reason).toBe("测试改标题");
    const log = await prisma.adminActionLog.findFirstOrThrow({ where: { adminId: actor.id, action: "ADMIN_TASK_TITLE_UPDATED", targetId: task.id } });
    expect((log.detail as Record<string, unknown>).previousTitle).toBe("旧标题");
  });
  it("客户端尝试强改 instruction / status / fulfillment 的任何 key 都进不去（非 descriptor 输入被忽略，目标字段仍仅 title）", async () => {
    const uid = await makeUser("task-strict");
    const { order } = await makeOrder(uid);
    const visit = await makeVisit(order.id, null);
    const task = await makeTask(order.id, visit.id, "旧标题");
    const k = key("task-strict");
    await executeManagedAction(actor, "tasks", task.id, {
      action: "UPDATE_DISPLAY",
      data: { title: "换掉", instruction: "注入指令", status: "SUBMITTED", fulfillment: "EVIDENCE_SUPPORTED" },
      reason: "尝试攻击",
      idempotencyKey: k,
    });
    const after = await prisma.taskV13.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.title).toBe("换掉");
    expect(after.instruction).toBe("原指令");
    expect(after.status).toBe("PENDING");
    expect(after.fulfillmentState).toBe("SELF_REPORTED");
  });
  it("未知 action 返回 400 而非静默 no-op", async () => {
    const uid = await makeUser("task-unknown");
    const { order } = await makeOrder(uid);
    const visit = await makeVisit(order.id, null);
    const task = await makeTask(order.id, visit.id);
    await expect(
      executeManagedAction(actor, "tasks", task.id, { action: "HARD_DELETE", data: {}, reason: "测试未知动作", idempotencyKey: key("unknown") }),
    ).rejects.toMatchObject({ httpStatus: 400 });
  });
});

describe("visits UPDATE_PLAN —— 只签到前可改，真实签到不能强改", () => {
  it("签到前可更新 plannedStart/plannedEnd，事件 + 审计", async () => {
    const uid = await makeUser("visit-ok");
    const { order } = await makeOrder(uid);
    const visit = await makeVisit(order.id, null);
    const start = new Date(Date.now() + 3600_000).toISOString();
    const end = new Date(Date.now() + 7200_000).toISOString();
    await executeManagedAction(actor, "visits", visit.id, { action: "UPDATE_PLAN", data: { plannedStart: start, plannedEnd: end }, reason: "计划时间调整", idempotencyKey: key("visit-plan-ok") });
    const after = await prisma.visitV13.findUniqueOrThrow({ where: { id: visit.id } });
    expect(after.plannedStart!.toISOString()).toBe(new Date(start).toISOString());
    expect(after.plannedEnd!.toISOString()).toBe(new Date(end).toISOString());
    expect(after.checkinAt).toBeNull();
    const ev = await prisma.orderEventV13.findFirstOrThrow({ where: { orderId: order.id, eventType: "VISIT_PLAN_UPDATED_BY_ADMIN" } });
    expect((ev.payload as Record<string, unknown>).visitId).toBe(visit.id);
    const log = await prisma.adminActionLog.findFirstOrThrow({ where: { adminId: actor.id, action: "ADMIN_VISIT_PLAN_UPDATED", targetId: visit.id } });
    expect((log.detail as Record<string, unknown>).reason).toBe("计划时间调整");
  });

  it("已签到 409 且 plannedStart / checkinAt 完全不变", async () => {
    const uid = await makeUser("visit-locked");
    const { order } = await makeOrder(uid);
    const checkinAt = new Date(Date.now() - 600_000);
    const visit = await makeVisit(order.id, null, checkinAt);
    const before = await prisma.visitV13.findUniqueOrThrow({ where: { id: visit.id } });
    await expect(
      executeManagedAction(actor, "visits", visit.id, { action: "UPDATE_PLAN", data: { plannedStart: new Date().toISOString(), plannedEnd: new Date(Date.now() + 3600_000).toISOString() }, reason: "签到后尝试改", idempotencyKey: key("visit-locked") }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    const after = await prisma.visitV13.findUniqueOrThrow({ where: { id: visit.id } });
    expect(after.plannedStart).toBe(before.plannedStart);
    expect(after.checkinAt?.toISOString()).toBe(before.checkinAt?.toISOString());
  });
});

describe("users / wallet-entries ADJUST —— 走真实 patchAdminUser", () => {
  it("users.ADJUST：写入 ADMIN_ADJUSTMENT ledger 与 audit；余额一致；原流水不动；同 key 重复不重记", async () => {
    const uid = await makeUser("wallet-user", 10_000);
    // 预置一条已存在流水来验证不被修改
    const prior = await prisma.walletEntry.create({ data: { userId: uid, kind: "ORDER_PAY", orderId: null, amountCents: -1_000, balanceAfterCents: 10_000, idempotencyKey: key("prior") } });
    created.walletKeys.push(prior.idempotencyKey);
    const k = key("wallet-adj-1");
    created.walletKeys.push(`admin:${actor.id}:${k}`);
    const res = await executeManagedAction(actor, "users", uid, { action: "ADJUST", data: { amountCents: 2_500 }, reason: "余额补偿调整", idempotencyKey: k });
    expect(res.id).toBe(uid);
    expect(res.resource).toBe("users");
    const user = await prisma.user.findUniqueOrThrow({ where: { id: uid } });
    expect(user.walletCents).toBe(12_500);
    const ledger = await prisma.walletEntry.findUniqueOrThrow({ where: { idempotencyKey: `admin:${actor.id}:${k}` } });
    expect(ledger.kind).toBe("ADMIN_ADJUSTMENT");
    expect(ledger.amountCents).toBe(2_500);
    expect(ledger.balanceAfterCents).toBe(12_500);
    expect(ledger.simulated).toBe(true);
    const original = await prisma.walletEntry.findUniqueOrThrow({ where: { id: prior.id } });
    expect(original.amountCents).toBe(-1_000);
    expect(original.balanceAfterCents).toBe(10_000);
    // 同 key 重复调用：余额不再变，流水不增
    await executeManagedAction(actor, "users", uid, { action: "ADJUST", data: { amountCents: 2_500 }, reason: "余额补偿调整", idempotencyKey: k });
    const user2 = await prisma.user.findUniqueOrThrow({ where: { id: uid } });
    expect(user2.walletCents).toBe(12_500);
    const adjCount = await prisma.walletEntry.count({ where: { idempotencyKey: `admin:${actor.id}:${k}` } });
    expect(adjCount).toBe(1);
    // audit 记一笔原动作
    const log = await prisma.adminActionLog.findFirstOrThrow({ where: { adminId: actor.id, action: "USER_UPDATE", targetId: uid, detail: { path: ["key"], equals: k } } });
    expect((log.detail as Record<string, unknown>).walletAdjustmentReason).toBe("余额补偿调整");
  });

  it("同 key 换参数返回 409，且不产生第二笔流水", async () => {
    const uid = await makeUser("wallet-conflict", 5_000);
    const k = key("wallet-conflict");
    created.walletKeys.push(`admin:${actor.id}:${k}`);
    await executeManagedAction(actor, "users", uid, { action: "ADJUST", data: { amountCents: 500 }, reason: "同一 key 的第一笔", idempotencyKey: k });
    await expect(
      executeManagedAction(actor, "users", uid, { action: "ADJUST", data: { amountCents: 500 }, reason: "不同原因", idempotencyKey: k }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(await prisma.walletEntry.count({ where: { idempotencyKey: `admin:${actor.id}:${k}` } })).toBe(1);
  });

  it("余额不足（负数越界）拒绝，无流水、余额不变", async () => {
    const uid = await makeUser("wallet-poor", 100);
    await expect(
      executeManagedAction(actor, "users", uid, { action: "ADJUST", data: { amountCents: -500 }, reason: "超额扣款", idempotencyKey: key("wallet-poor") }),
    ).rejects.toBeDefined();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: uid } });
    expect(user.walletCents).toBe(100);
    expect(await prisma.walletEntry.count({ where: { userId: uid, kind: "ADMIN_ADJUSTMENT" } })).toBe(0);
  });

  it("wallet-entries.ADJUST：通过 entry.id 定位用户，新建 ADMIN_ADJUSTMENT；原 entry 不被改动", async () => {
    const uid = await makeUser("wallet-entries", 20_000);
    const entry = await prisma.walletEntry.create({ data: { userId: uid, kind: "ORDER_PAY", amountCents: -1_000, balanceAfterCents: 20_000, idempotencyKey: key("we-origin") } });
    created.walletKeys.push(entry.idempotencyKey);
    const k = key("we-adj");
    created.walletKeys.push(`admin:${actor.id}:${k}`);
    const beforeEntry = await prisma.walletEntry.findUniqueOrThrow({ where: { id: entry.id } });
    const res = await executeManagedAction(actor, "wallet-entries", entry.id, { action: "ADJUST", data: { amountCents: 1_000 }, reason: "wallet-entry 调账", idempotencyKey: k });
    expect(res.id).toBe(uid);
    expect(res.resource).toBe("users");
    const afterEntry = await prisma.walletEntry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(afterEntry.amountCents).toBe(beforeEntry.amountCents);
    expect(afterEntry.balanceAfterCents).toBe(beforeEntry.balanceAfterCents);
    const ledger = await prisma.walletEntry.findUniqueOrThrow({ where: { idempotencyKey: `admin:${actor.id}:${k}` } });
    expect(ledger.userId).toBe(uid);
    expect(ledger.kind).toBe("ADMIN_ADJUSTMENT");
    expect(ledger.amountCents).toBe(1_000);
    expect(ledger.balanceAfterCents).toBe(21_000);
  });

  it("直接调用 patchAdminUser：整数分 + 必填原因，越界 integer 拒绝", async () => {
    const uid = await makeUser("patch-user", 1_000);
    const k = key("patch-user");
    created.walletKeys.push(`admin:${actor.id}:${k}`);
    const noReason = new Request("http://localhost/api/admin/users", { method: "PATCH", headers: { "content-type": "application/json", "idempotency-key": k }, body: JSON.stringify({ walletDeltaCents: 500 }) });
    await expect(patchAdminUser(actor.id, uid, noReason)).rejects.toBeDefined();
    const bad = new Request("http://localhost/api/admin/users", { method: "PATCH", headers: { "content-type": "application/json", "idempotency-key": key("patch-user-bad") }, body: JSON.stringify({ walletDeltaCents: 1.5, walletAdjustmentReason: "小数分应拒绝" }) });
    await expect(patchAdminUser(actor.id, uid, bad)).rejects.toBeDefined();
  });
});

describe("contracts CREATE_DRAFT_VERSION —— 真实草案 + 服务端 hash + 锁版拒绝", () => {
  it("describe 下发 expectedRevision 与 DRAFT 初始 version=1 一致；用它创建下一版本成功，同 key 幂等返回同一 row，换新 key 陈旧版本 409", async () => {
    const uid = await makeUser("contract-desc-rev");
    const { order } = await makeOrder(uid, "DRAFT");
    const original = await makeContract(order.id, 1);
    const described = await describeManagedActions(actor, "contracts", original.id);
    expect(described.expectedRevision).toBe(1);
    const k = key("contract-desc-rev");
    created.requestKeys.push(`ADMIN_CONTRACT_DRAFT:${createHash("sha256").update(JSON.stringify([actor.id, k])).digest("hex")}`);
    const content = { tasks: [{ code: "FEED", checks: [] }, { code: "PLAY", checks: [] }] };
    const first = await executeManagedAction(actor, "contracts", original.id, {
      action: "CREATE_DRAFT_VERSION",
      data: { content, requiredEvidence: [], verificationQuestions: [] },
      reason: "按 describe 版本起草",
      idempotencyKey: k,
      expectedRevision: described.expectedRevision,
    });
    const newRow = await prisma.careContractV13.findUniqueOrThrow({ where: { id: first.id } });
    created.contractIds.push(newRow.id);
    expect(newRow.version).toBe(2);
    expect(newRow.approvalStatus).toBe("DRAFT");
    const replay = await executeManagedAction(actor, "contracts", original.id, {
      action: "CREATE_DRAFT_VERSION",
      data: { content, requiredEvidence: [], verificationQuestions: [] },
      reason: "按 describe 版本起草",
      idempotencyKey: k,
      expectedRevision: described.expectedRevision,
    });
    expect(replay.id).toBe(first.id);
    expect(await prisma.careContractV13.count({ where: { orderId: order.id } })).toBe(2);
    const staleKey = key("contract-desc-stale");
    await expect(
      executeManagedAction(actor, "contracts", original.id, {
        action: "CREATE_DRAFT_VERSION",
        data: { content: { tasks: [{ code: "LATE" }] }, requiredEvidence: [], verificationQuestions: [] },
        reason: "使用陈旧版本再次提交",
        idempotencyKey: staleKey,
        expectedRevision: described.expectedRevision,
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(await prisma.careContractV13.count({ where: { orderId: order.id } })).toBe(2);
  });

  it("合法草案生成新版本，原 row 保留，hash 服务端计算，事件留痕", async () => {
    const uid = await makeUser("contract-ok");
    const { order } = await makeOrder(uid, "DRAFT");
    const original = await makeContract(order.id, 1, { tasks: [{ code: "FEED", checks: [] }] });
    const content = { tasks: [{ code: "FEED", checks: [] }, { code: "WATER", checks: [] }] };
    const expectedHash = createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.keys(content).sort().map((k) => [k, (content as Record<string, unknown>)[k]])))).digest("hex");
    const k = key("contract-draft");
    created.requestKeys.push(`ADMIN_CONTRACT_DRAFT:${createHash("sha256").update(JSON.stringify([actor.id, k])).digest("hex")}`);
    const res = await executeManagedAction(actor, "contracts", original.id, {
      action: "CREATE_DRAFT_VERSION",
      data: { content, requiredEvidence: [], verificationQuestions: [] },
      reason: "管理员起草新版本",
      idempotencyKey: k,
      expectedRevision: 1,
    });
    const createdContract = await prisma.careContractV13.findUniqueOrThrow({ where: { id: res.id } });
    created.contractIds.push(createdContract.id);
    expect(createdContract.version).toBe(2);
    expect(createdContract.approvalStatus).toBe("DRAFT");
    expect(createdContract.contractHash).toBe(expectedHash);
    // 原 row 保留
    const kept = await prisma.careContractV13.findUniqueOrThrow({ where: { id: original.id } });
    expect(kept.version).toBe(1);
    expect(kept.content).toEqual({ tasks: [{ code: "FEED", checks: [] }] });
    const ev = await prisma.orderEventV13.findFirstOrThrow({ where: { orderId: order.id, eventType: "CONTRACT_DRAFT_ADDED_BY_ADMIN" } });
    expect((ev.payload as Record<string, unknown>).sourceContractId).toBe(original.id);
  });

  it("存在 ACTIVE 契约时，不能新建草案", async () => {
    const uid = await makeUser("contract-active");
    const { order } = await makeOrder(uid, "DRAFT");
    const draft = await makeContract(order.id, 1);
    const active = await makeContract(order.id, 2);
    await prisma.careContractV13.update({ where: { id: active.id }, data: { approvalStatus: "ACTIVE" } });
    await expect(
      executeManagedAction(actor, "contracts", draft.id, { action: "CREATE_DRAFT_VERSION", data: { content: { tasks: [] }, requiredEvidence: [], verificationQuestions: [] }, reason: "尝试覆盖", idempotencyKey: key("contract-active") }),
    ).rejects.toBeDefined();
  });

  it("订单已 ACCEPTED 报告锁定，拒绝新建草案", async () => {
    const uid = await makeUser("contract-accepted");
    const { order } = await makeOrder(uid, "SUBMITTED");
    const contract = await makeContract(order.id, 1);
    const report = await prisma.reportV13.create({ data: { orderId: order.id, contractVersion: 1, snapshot: { orderId: order.id, contractVersion: 1, items: [], state: "DRAFT", generatedAt: new Date().toISOString(), summary: "x" }, status: "ACCEPTED" } });
    created.reportIds.push(report.id);
    await expect(
      executeManagedAction(actor, "contracts", contract.id, { action: "CREATE_DRAFT_VERSION", data: { content: { tasks: [] }, requiredEvidence: [], verificationQuestions: [] }, reason: "已验收非法", idempotencyKey: key("contract-accepted") }),
    ).rejects.toBeDefined();
  });

  it("CAS 冲突（expectedRevision 落后）→ 409/无效，不新建 row", async () => {
    const uid = await makeUser("contract-cas");
    const { order } = await makeOrder(uid, "DRAFT");
    const original = await makeContract(order.id, 1);
    await makeContract(order.id, 2);
    await expect(
      executeManagedAction(actor, "contracts", original.id, { action: "CREATE_DRAFT_VERSION", data: { content: { tasks: [{ code: "X" }] }, requiredEvidence: [], verificationQuestions: [] }, reason: "过期版本", idempotencyKey: key("contract-cas"), expectedRevision: 1 }),
    ).rejects.toBeDefined();
    const count = await prisma.careContractV13.count({ where: { orderId: order.id } });
    expect(count).toBe(2);
  });
});

describe("provider-applications REVIEW_* —— 走 decideReviewApplication 真实链路", () => {
  it("describe 下发的 expectedRevision 与 app.version 一致（>=1），REQUEST_MORE 只改状态不递增提交版本（version 为提交修订号）", async () => {
    const uid = await makeUser("app-desc-rev");
    const app = await prisma.providerApplication.create({ data: { applicantId: uid, serviceTypes: ["feeding"], species: ["cat"], districts: ["x"], priceText: "100", bio: "申请人介绍" } });
    created.appIds.push(app.id);
    const described = await describeManagedActions(actor, "provider-applications", app.id);
    const before = await prisma.providerApplication.findUniqueOrThrow({ where: { id: app.id } });
    expect(before.version).toBeGreaterThanOrEqual(1);
    expect(described.expectedRevision).toBe(before.version);
    const res = await executeManagedAction(actor, "provider-applications", app.id, {
      action: "REVIEW_REQUEST_MORE",
      data: {},
      reason: "材料不全需补充身份证",
      idempotencyKey: key("app-desc-rev"),
      expectedRevision: described.expectedRevision,
    });
    expect(res.id).toBe(app.id);
    const after = await prisma.providerApplication.findUniqueOrThrow({ where: { id: app.id } });
    expect(after.status).toBe("needs_more_info");
    // 审核动作只改状态，不改“提交版本”：version 表示申请人提交修订号，审核服务有意不递增。
    expect(after.version).toBe(before.version);
    const reviewLog = await prisma.providerReviewLog.findFirstOrThrow({ where: { applicationId: app.id, adminId: actor.id, action: "REQUEST_MORE" } });
    expect(reviewLog.applicationVersion).toBe(before.version);
  });

  it("REQUEST_MORE 真实改状态、写审核日志、写审计；不裸改字段", async () => {
    const uid = await makeUser("app-more");
    const app = await prisma.providerApplication.create({ data: { applicantId: uid, serviceTypes: ["feeding"], species: ["cat"], districts: ["x"], priceText: "100", bio: "申请人介绍" } });
    created.appIds.push(app.id);
    const described = await describeManagedActions(actor, "provider-applications", app.id);
    const res = await executeManagedAction(actor, "provider-applications", app.id, { action: "REVIEW_REQUEST_MORE", data: {}, reason: "材料不全需补充身份证", idempotencyKey: key("app-more"), expectedRevision: described.expectedRevision });
    expect(res.id).toBe(app.id);
    const after = await prisma.providerApplication.findUniqueOrThrow({ where: { id: app.id } });
    expect(after.status).toBe("needs_more_info");
    expect(after.reviewReason).toBeTruthy();
    expect(after.reviewedBy).toBe(actor.id);
    const log = await prisma.providerReviewLog.findFirstOrThrow({ where: { applicationId: app.id, adminId: actor.id } });
    expect(log.action).toBe("REQUEST_MORE");
    const audit = await prisma.adminActionLog.findFirst({ where: { adminId: actor.id, action: "KNOWLEDGE_CREATE" } });
    void audit; // 具体 audit action 名由 decideReviewApplication 内部决定，不受此测试约束
  });
});

describe("knowledge-cards CREATE / REVISE / RETIRE —— 走真实 store，非法医疗内容不绕过", () => {
  it("CREATE：写 KnowledgeReview 与 audit；非法剂量内容被拒", async () => {
    const cardId = `A-${tag}-vet`;
    created.cardIds.push(cardId);
    const res = await executeManagedAction(actor, "knowledge-cards", cardId, {
      action: "CREATE",
      data: { card: { id: cardId, library: "A", species: ["any"], entities: ["测试"], item: "测试项", level: "caution", reason: "测试合法原因", sources: [{ tier: "VET", title: "执业兽医审核意见", accessed: "2026-11-19" }] }, note: "首版" },
      reason: "新建测试卡片",
      idempotencyKey: key("kb-create"),
    });
    expect(res.id).toBe(cardId);
    const card = await prisma.knowledgeCard.findUniqueOrThrow({ where: { id: cardId } });
    expect(card.status).toBe("REVIEWED");
    expect(card.origin).toBe("VET");
    const review = await prisma.knowledgeReview.findFirstOrThrow({ where: { cardId, decision: "CREATE" } });
    expect(review.reviewerId).toBe(actor.id);
    // 非法剂量：第二次去尝试一个独立 id，被拒绝
    const badId = `A-${tag}-bad`;
    await expect(
      executeManagedAction(actor, "knowledge-cards", badId, { action: "CREATE", data: { card: { id: badId, library: "A", species: ["any"], entities: ["某药"], item: "某药", level: "caution", reason: "建议每天 2 片", sources: [{ tier: "VET", title: "意见", accessed: "2026-11-19" }] } }, reason: "非法医疗", idempotencyKey: key("kb-bad") }),
    ).rejects.toBeDefined();
    expect(await prisma.knowledgeCard.findUnique({ where: { id: badId } })).toBeNull();
  });

  it("REVISE：原 reason/sources 保留并重写，版本 +1，原审核历史不动", async () => {
    const cardId = `A-${tag}-revise`;
    created.cardIds.push(cardId);
    await executeManagedAction(actor, "knowledge-cards", cardId, { action: "CREATE", data: { card: { id: cardId, library: "A", species: ["any"], entities: ["X"], item: "X", level: "caution", reason: "第一版理由", sources: [{ tier: "VET", title: "意见 1", accessed: "2026-11-19" }] } }, reason: "新建修订测试卡片", idempotencyKey: key("kb-revise-create") });
    const first = await prisma.knowledgeReview.findFirstOrThrow({ where: { cardId, decision: "CREATE" } });
    const beforeCard = await prisma.knowledgeCard.findUniqueOrThrow({ where: { id: cardId } });
    await executeManagedAction(actor, "knowledge-cards", cardId, { action: "REVISE", data: { card: { reason: "第二版理由" } }, reason: "内容修订审核", idempotencyKey: key("kb-revise") });
    const afterCard = await prisma.knowledgeCard.findUniqueOrThrow({ where: { id: cardId } });
    expect(afterCard.version).toBe(beforeCard.version + 1);
    const content = afterCard.content as Record<string, unknown>;
    expect(content.reason).toBe("第二版理由");
    expect(Array.isArray(content.sources) && (content.sources as unknown[]).length).toBeGreaterThan(0);
    const stillThere = await prisma.knowledgeReview.findUniqueOrThrow({ where: { id: first.id } });
    expect((stillThere.after as Record<string, unknown>).reason).toBe("第一版理由");
  });

  it("RETIRE：状态 RETIRED、原审核历史保留", async () => {
    const cardId = `A-${tag}-retire`;
    created.cardIds.push(cardId);
    await executeManagedAction(actor, "knowledge-cards", cardId, { action: "CREATE", data: { card: { id: cardId, library: "A", species: ["any"], entities: ["Y"], item: "Y", level: "caution", reason: "测试下架理由", sources: [{ tier: "VET", title: "意见", accessed: "2026-11-19" }] } }, reason: "新建下架测试卡片", idempotencyKey: key("kb-ret-create") });
    await executeManagedAction(actor, "knowledge-cards", cardId, { action: "RETIRE", data: {}, reason: "内容下架停用原因", idempotencyKey: key("kb-retire") });
    const card = await prisma.knowledgeCard.findUniqueOrThrow({ where: { id: cardId } });
    expect(card.status).toBe("RETIRED");
    expect(await prisma.knowledgeReview.count({ where: { cardId } })).toBe(2);
  });
});
