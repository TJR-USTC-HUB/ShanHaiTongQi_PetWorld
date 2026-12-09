import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  applyState,
  createRecord,
  executeDelete,
  getDetail,
  listRecords,
  previewDelete,
  restoreDelete,
  updateRecord,
  type SuperActor,
} from "@/server/admin/data-manager";
import { V5ApiError } from "@/lib/auth/guard";

/**
 * Real database integration tests for the SUPER console engine. No mocks:
 * every assertion runs against PostgreSQL through the actual Prisma client.
 *
 * Isolation contract:
 *   - a unique `adminSUPERACTIVE/support` style scope tag prefixes every fixture;
 *   - all cleanup deletes only ids this file created (users/pets/states/jobs/logs);
 *   - shared tables are never truncated and unrelated rows are never touched.
 */

const scope = `adminSUPERACTIVE-support-${randomUUID()}`;
const created: {
  userIds: string[];
  petIds: string[];
  adminIds: string[];
  auditIds: string[];
  jobKeys: string[];
  states: Array<{ resource: string; recordId: string }>;
} = { userIds: [], petIds: [], adminIds: [], auditIds: [], jobKeys: [], states: [] };

let actor: SuperActor;
let ownerId = "";
let altOwnerId = "";
let petId = "";

const key = () => `${scope}-key-${randomUUID()}`;

async function findAuditIds(action: string, targetId: string): Promise<string[]> {
  const logs = await prisma.adminActionLog.findMany({
    where: { action, targetId },
    select: { id: true },
  });
  for (const log of logs) if (!created.auditIds.includes(log.id)) created.auditIds.push(log.id);
  return logs.map((l) => l.id);
}

async function trackState(resource: string, recordId: string) {
  created.states.push({ resource, recordId });
}

async function trackJob(requestKey: string) {
  if (!created.jobKeys.includes(requestKey)) created.jobKeys.push(requestKey);
}

async function makeUser(label: string) {
  const user = await prisma.user.create({
    data: { displayName: `${scope}-${label}`, demoKey: `${scope}-${label}-${randomUUID()}` },
  });
  created.userIds.push(user.id);
  return user.id;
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

  ownerId = await makeUser("owner");
  altOwnerId = await makeUser("owner-alt");
  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `${scope}-pet`,
      name: `${scope}-团子`,
      species: "猫",
      profile: { sample: true },
      publicPrefs: { isPublic: false },
    },
  });
  petId = pet.id;
  created.petIds.push(pet.id);
});

async function cleanup() {
  try {
    if (created.states.length > 0) {
      for (const s of created.states) {
        await prisma.managedRecordState.deleteMany({ where: { resource: s.resource, recordId: s.recordId } });
      }
    }
    if (created.jobKeys.length > 0) {
      await prisma.dataMaintenanceJob.deleteMany({ where: { requestKey: { in: created.jobKeys } } });
    }
    const orderIds = (
      await prisma.order.findMany({ where: { ownerId: { in: created.userIds } }, select: { id: true } })
    ).map((o) => o.id);
    if (orderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    }
    if (created.petIds.length > 0) {
      await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    }
    if (created.auditIds.length > 0) {
      await prisma.adminActionLog.deleteMany({ where: { id: { in: created.auditIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
    if (created.adminIds.length > 0) {
      await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
    }
  } catch {
    // cleanup best-effort never masks a test failure
  }
}

describe("SUPER 控制台：真实数据库集成", () => {
  it("并发同一幂等键只建一个用户并写一条审计", async () => {
    const requestKey = key();
    trackJob(requestKey);
    const reason = "并发创建示例用户";
    const payload = {
      displayName: `${scope}-并发用户`,
      role: "USER" as const,
      phone: `139${randomUUID().slice(0, 8)}`,
    };

    const results = await Promise.allSettled([
      createRecord(actor, "users", { data: payload, reason, idempotencyKey: requestKey }),
      createRecord(actor, "users", { data: payload, reason, idempotencyKey: requestKey }),
    ]);

    const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ id: string; state: { revision: number } }> => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const r of rejected) {
      expect(r.reason instanceof V5ApiError).toBe(true);
    }
    const ids = new Set(fulfilled.map((r) => r.value.id));
    expect(ids.size).toBe(1);
    const createdId = [...ids][0];
    created.userIds.push(createdId);

    const users = await prisma.user.findMany({
      where: { displayName: payload.displayName },
      select: { id: true },
    });
    expect(users.length).toBe(1);
    expect(users[0]?.id).toBe(createdId);

    const auditIds = await findAuditIds("DATA_CREATE:users", createdId);
    expect(auditIds.length).toBe(1);

    const stored = await prisma.dataMaintenanceJob.findUnique({ where: { requestKey }, select: { input: true } });
    expect(stored).not.toBeNull();
  });

  it("同一幂等键不同载荷返回409且不产生第二用户", async () => {
    const requestKey = key();
    trackJob(requestKey);
    const first = await createRecord(actor, "users", {
      data: { displayName: `${scope}-载荷A`, role: "USER" },
      reason: "第一次创建",
      idempotencyKey: requestKey,
    });
    created.userIds.push(first.id);

    await expect(
      createRecord(actor, "users", {
        data: { displayName: `${scope}-载荷B`, role: "USER" },
        reason: "第一次创建",
        idempotencyKey: requestKey,
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", httpStatus: 409 });

    const count = await prisma.user.count({ where: { displayName: { contains: `${scope}-载荷` } } });
    expect(count).toBe(1);
  });

  it("非法枚举值被拒绝", async () => {
    const requestKey = key();
    trackJob(requestKey);
    await expect(
      createRecord(actor, "users", {
        data: { displayName: `${scope}-非法枚举`, role: "SUPER" },
        reason: "测试非法枚举",
        idempotencyKey: requestKey,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("详情投影省略秘密字段", async () => {
    const detail = await getDetail("users", ownerId);
    const keys = Object.keys(detail.values);
    expect(keys).toContain("displayName");
    for (const k of keys) expect(k.toLowerCase()).not.toMatch(/password|token|secret|hash|session/);
  });

  it("带期望版本并发更新，恰好一次成功", async () => {
    const target = await prisma.pet.create({
      data: {
        ownerId,
        slug: `${scope}-pet-upd-${randomUUID()}`,
        name: `${scope}-更新前`,
        species: "猫",
        profile: {},
        publicPrefs: {},
      },
    });
    created.petIds.push(target.id);
    await trackState("pets", target.id);

    const kA = key();
    const kB = key();
    trackJob(kA);
    trackJob(kB);
    const results = await Promise.allSettled([
      updateRecord(actor, "pets", target.id, {
        data: { name: `${scope}-更新后A` },
        reason: "并发更新A",
        idempotencyKey: kA,
        expectedRevision: 0,
      }),
      updateRecord(actor, "pets", target.id, {
        data: { name: `${scope}-更新后B` },
        reason: "并发更新B",
        idempotencyKey: kB,
        expectedRevision: 0,
      }),
    ]);
    const success = results.filter((r) => r.status === "fulfilled");
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(success.length).toBe(1);
    expect(failures.length).toBe(1);
    expect(failures[0]?.reason instanceof V5ApiError).toBe(true);
    // 落败的一方必须是「版本冲突」这一种明确结果，不能是笼统失败。
    expect(failures[0]?.reason).toMatchObject({ code: "REVISION_CONFLICT", httpStatus: 409 });

    const state = await prisma.managedRecordState.findUnique({
      where: { resource_recordId: { resource: "pets", recordId: target.id } },
      select: { revision: true },
    });
    expect(state?.revision).toBe(1);

    const auditIds = await findAuditIds("DATA_UPDATE:pets", target.id);
    expect(auditIds.length).toBe(1);
  });

  it("用过期版本更新被拒绝，且不改动真实数据", async () => {
    const target = await prisma.pet.create({
      data: {
        ownerId,
        slug: `${scope}-pet-stale-${randomUUID()}`,
        name: `${scope}-原值`,
        species: "猫",
        profile: {},
        publicPrefs: {},
      },
    });
    created.petIds.push(target.id);
    await trackState("pets", target.id);

    const firstKey = key();
    trackJob(firstKey);
    await updateRecord(actor, "pets", target.id, {
      data: { name: `${scope}-第一次改` },
      reason: "第一次修改",
      idempotencyKey: firstKey,
      expectedRevision: 0,
    });

    // 旧页面拿着 revision=0 再次提交：必须 409，不能覆盖刚完成的修改。
    const staleKey = key();
    trackJob(staleKey);
    await expect(
      updateRecord(actor, "pets", target.id, {
        data: { name: `${scope}-旧页面覆盖` },
        reason: "旧页面提交",
        idempotencyKey: staleKey,
        expectedRevision: 0,
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT", httpStatus: 409 });

    const row = await prisma.pet.findUnique({ where: { id: target.id }, select: { name: true } });
    expect(row?.name).toBe(`${scope}-第一次改`);
    const state = await prisma.managedRecordState.findUnique({
      where: { resource_recordId: { resource: "pets", recordId: target.id } },
      select: { revision: true },
    });
    expect(state?.revision).toBe(1);
    // 被拒绝的那次不写审计、不写 job。
    expect(await findAuditIds("DATA_UPDATE:pets", target.id)).toHaveLength(1);
    expect(await prisma.dataMaintenanceJob.count({ where: { requestKey: staleKey } })).toBe(0);
  });

  it("归档后可恢复，真实状态来回切换", async () => {
    const target = await prisma.pet.create({
      data: {
        ownerId,
        slug: `${scope}-pet-state-${randomUUID()}`,
        name: `${scope}-归档对象`,
        species: "猫",
        profile: {},
        publicPrefs: {},
      },
    });
    created.petIds.push(target.id);
    await trackState("pets", target.id);
    const archiveKey = key();
    const restoreKey = key();
    trackJob(archiveKey);
    trackJob(restoreKey);

    const archived = await applyState(actor, "pets", target.id, "archive", {
      reason: "测试归档",
      idempotencyKey: archiveKey,
      expectedRevision: 0,
    });
    expect(archived.archivedAt).not.toBeNull();
    const afterArchive = await prisma.managedRecordState.findUniqueOrThrow({
      where: { resource_recordId: { resource: "pets", recordId: target.id } },
    });
    expect(afterArchive.archivedAt).not.toBeNull();

    const restored = await applyState(actor, "pets", target.id, "restore", {
      reason: "测试恢复",
      idempotencyKey: restoreKey,
      expectedRevision: archived.revision,
    });
    expect(restored.archivedAt).toBeNull();
    const afterRestore = await prisma.managedRecordState.findUniqueOrThrow({
      where: { resource_recordId: { resource: "pets", recordId: target.id } },
    });
    expect(afterRestore.archivedAt).toBeNull();
  });

  it("walletEntry 缺少 updatedAt 仍可列表，且只读枚举字段随响应返回", async () => {
    const entry = await prisma.walletEntry.create({
      data: {
        userId: ownerId,
        kind: "SIMULATED_ADJUSTMENT",
        amountCents: 100,
        balanceAfterCents: 100,
        idempotencyKey: `${scope}-wallet-${randomUUID()}`,
        simulated: true,
      },
    });

    try {
      const result = await listRecords("wallet-entries", { page: 1, pageSize: 20, sortKey: "createdAt" });
      const row = result.items.find((i) => i.id === entry.id);
      expect(row).toBeDefined();
      if (row) {
        expect(row.values.kind).toBe("SIMULATED_ADJUSTMENT");
        expect(row.values.amountCents).toBe(100);
      }

      const detail = await getDetail("wallet-entries", entry.id);
      expect(Object.keys(detail.values)).toContain("kind");
      expect(detail.metadata.fields.some((f) => f.key === "kind" && f.readOnly)).toBe(true);
      expect(detail.actions.canUpdate).toBe(false);
    } finally {
      await prisma.walletEntry.deleteMany({ where: { id: entry.id } });
    }
  });

  it("未被引用的地址可删除，被引用的宠物删除被拒绝，且不删除范围外数据", async () => {
    const address = await prisma.serviceAddress.create({
      data: { ownerId, label: `${scope}-地址`, district: "海淀区", detail: "示例详细地址" },
    });
    try {
      const preview = await previewDelete(actor, "addresses", address.id, {
        reason: "清理未引用地址",
        idempotencyKey: key(),
      });
      expect(preview.restricted).toBe(false);
      const result = await executeDelete(actor, "addresses", address.id, {
        previewId: preview.previewId,
        expectedRevision: 0,
        reason: "清理未引用地址",
        idempotencyKey: key(),
      });
      expect(result.deleted).toBe(true);
      expect(await prisma.serviceAddress.findUnique({ where: { id: address.id } })).toBeNull();
    } finally {
      await prisma.serviceAddress.deleteMany({ where: { id: address.id } });
    }

    // 被引用的宠物删除必须被拒绝，同时保留该宠物本身与其它用户数据
    const order = await prisma.order.create({
      data: {
        source: "PLATFORM_MATCHED",
        ownerId,
        petId,
        status: "DRAFT",
        serviceType: "CAT_HOME_VISIT",
        priceCents: 1000,
      },
    });
    try {
      const preview = await previewDelete(actor, "pets", petId, {
        reason: "检查被引用宠物",
        idempotencyKey: key(),
      });
      expect(preview.restricted).toBe(true);
      await expect(
        executeDelete(actor, "pets", petId, {
          previewId: preview.previewId,
          expectedRevision: 0,
          reason: "检查被引用宠物",
          idempotencyKey: key(),
        }),
      ).rejects.toMatchObject({ code: "DELETE_RESTRICTED" });
      expect(await prisma.pet.findUnique({ where: { id: petId } })).not.toBeNull();
      expect(await prisma.user.findUnique({ where: { id: ownerId } })).not.toBeNull();
      expect(await prisma.user.findUnique({ where: { id: altOwnerId } })).not.toBeNull();
    } finally {
      await prisma.order.deleteMany({ where: { id: order.id } });
    }
  });

  it("同一预览幂等键重放返回同一预览，不产生第二条 job", async () => {
    const address = await prisma.serviceAddress.create({
      data: { ownerId, label: `${scope}-重放地址`, district: "朝阳区", detail: "重放详细地址" },
    });
    const requestKey = key();
    trackJob(requestKey);
    try {
      const first = await previewDelete(actor, "addresses", address.id, {
        reason: "重放删除预览",
        idempotencyKey: requestKey,
      });
      const second = await previewDelete(actor, "addresses", address.id, {
        reason: "重放删除预览",
        idempotencyKey: requestKey,
      });
      expect(second.previewId).toBe(first.previewId);
      expect(second.fingerprint).toBe(first.fingerprint);
      expect(second.restricted).toBe(false);
      const count = await prisma.dataMaintenanceJob.count({ where: { requestKey } });
      expect(count).toBe(1);
    } finally {
      await prisma.serviceAddress.deleteMany({ where: { id: address.id } });
    }
  });

  it("同一预览幂等键不同 id 载荷返回409", async () => {
    const a = await prisma.serviceAddress.create({
      data: { ownerId, label: `${scope}-冲突A`, district: "东城区", detail: "地址A" },
    });
    const b = await prisma.serviceAddress.create({
      data: { ownerId, label: `${scope}-冲突B`, district: "西城区", detail: "地址B" },
    });
    const requestKey = key();
    trackJob(requestKey);
    try {
      await previewDelete(actor, "addresses", a.id, { reason: "载荷不一致", idempotencyKey: requestKey });
      await expect(
        previewDelete(actor, "addresses", b.id, { reason: "载荷不一致", idempotencyKey: requestKey }),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", httpStatus: 409 });
      const count = await prisma.dataMaintenanceJob.count({ where: { requestKey } });
      expect(count).toBe(1);
    } finally {
      await prisma.serviceAddress.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    }
  });

  it("预览后直接改写真实行内容（state.revision 未变）执行删除被拒绝为 PREVIEW_STALE", async () => {
    const address = await prisma.serviceAddress.create({
      data: { ownerId, label: `${scope}-变更前`, district: "海淀区", detail: "原地址" },
    });
    try {
      const preview = await previewDelete(actor, "addresses", address.id, {
        reason: "检查越权修改后的拒绝",
        idempotencyKey: key(),
      });
      // Out-of-band edit that bypasses the managed-engine revision bump.
      await prisma.$executeRaw`UPDATE "ServiceAddress" SET "detail" = ${`${scope}-被偷偷改过`} WHERE "id" = ${address.id}`;
      const stateAfter = await prisma.managedRecordState.findUnique({
        where: { resource_recordId: { resource: "addresses", recordId: address.id } },
        select: { revision: true },
      });
      expect(stateAfter?.revision ?? 0).toBe(0);

      await expect(
        executeDelete(actor, "addresses", address.id, {
          previewId: preview.previewId,
          expectedRevision: 0,
          reason: "检查越权修改后的拒绝",
          idempotencyKey: key(),
        }),
      ).rejects.toMatchObject({ code: "PREVIEW_STALE", httpStatus: 409 });
      expect(await prisma.serviceAddress.findUnique({ where: { id: address.id } })).not.toBeNull();
    } finally {
      await prisma.serviceAddress.deleteMany({ where: { id: address.id } });
    }
  });

  it("篡改已执行删除回执签名必须被拒绝，且不得二次删除或伪造恢复", async () => {
    const address = await prisma.serviceAddress.create({
      data: { ownerId, label: `${scope}-篡改回执`, district: "丰台区", detail: "回执详细地址" },
    });
    const preview = await previewDelete(actor, "addresses", address.id, {
      reason: "篡改回执前删除",
      idempotencyKey: key(),
    });
    const execKey = key();
    trackJob(execKey);
    const exec = await executeDelete(actor, "addresses", address.id, {
      previewId: preview.previewId,
      expectedRevision: 0,
      reason: "篡改回执前删除",
      idempotencyKey: execKey,
    });
    expect(exec.deleted).toBe(true);
    const execJobId = exec.jobId;
    created.jobKeys.push(execJobId);

    // Forge a token: correct job id but a bogus signature suffix.
    const forged = `${execJobId}.${"0".repeat(64)}`;
    await expect(
      executeDelete(actor, "addresses", address.id, {
        previewId: forged,
        expectedRevision: 0,
        reason: "伪造回执",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "PREVIEW_INVALID" });

    // A valid replay token returns the recorded receipt without side effects.
    const replay = await executeDelete(actor, "addresses", address.id, {
      previewId: preview.previewId,
      expectedRevision: 0,
      reason: "篡改回执前删除",
      idempotencyKey: key(),
    });
    expect(replay.deleted).toBe(true);
    expect(replay.jobId).toBe(execJobId);
    const deletedAudit = await prisma.adminActionLog.count({
      where: { action: "DATA_DELETE:addresses", targetId: address.id },
    });
    expect(deletedAudit).toBe(1);

    // The stored backup must remain restorable via restoreDelete.
    const restoreKey = key();
    trackJob(restoreKey);
    const restored = await restoreDelete(actor, "addresses", address.id, {
      jobId: execJobId,
      reason: "回执篡改后恢复",
      idempotencyKey: restoreKey,
    });
    expect(restored.restored).toBe(true);
    expect(await prisma.serviceAddress.findUnique({ where: { id: address.id } })).not.toBeNull();
    await prisma.serviceAddress.deleteMany({ where: { id: address.id } });
  });
});

afterAll(async () => {
  await cleanup();
});
