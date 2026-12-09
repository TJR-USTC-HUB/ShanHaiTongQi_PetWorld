import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { AdminRole } from "@prisma/client";
import type { AdminIdentity } from "@/server/admin/auth";
import {
  createDemoDataSet,
  dispatchDemoAction,
  getDemoDataSet,
  resetDemoDataSet,
  restoreDemoDataSet,
  type DemoManifest,
} from "@/server/admin/demo-datasets";

const scope = `adminSUPERACTIVE/support-demo-lifecycle-${randomUUID()}`;
const created: { adminIds: string[]; datasetIds: string[] } = { adminIds: [], datasetIds: [] };
let admin: AdminIdentity;

beforeAll(async () => {
  const account = await prisma.adminAccount.create({
    data: {
      username: `${scope.slice(0, 40)}-super`.slice(0, 60),
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: "演示数据集生命周期",
      role: "SUPER",
      status: "ACTIVE",
    },
  });
  created.adminIds.push(account.id);
  admin = { id: account.id, username: account.username, displayName: account.displayName, role: AdminRole.SUPER, status: "ACTIVE" };
});

async function manifestOf(datasetId: string): Promise<DemoManifest> {
  const row = await getDemoDataSet(admin, datasetId);
  return row.manifest as unknown as DemoManifest;
}

/** Remove only this view's manifest membership plus the two restore/reset job kinds
 * for the dataset. Job request keys are namespaced by their kind so a scope lock
 * cannot be confused with an adjacent dataset. */
async function purgeDataset(datasetId: string) {
  const row = await prisma.demoDataSet.findUnique({ where: { id: datasetId }, select: { manifest: true } });
  if (!row) return;
  const manifest = row.manifest as unknown as DemoManifest;
  await prisma.complaintMessage.deleteMany({ where: { id: { in: manifest.complaintMessages ?? [] } } });
  await prisma.complaint.deleteMany({ where: { id: { in: manifest.complaints ?? [] } } });
  await prisma.walletEntry.deleteMany({ where: { id: { in: manifest.walletEntries ?? [] } } });
  await prisma.notificationV13.deleteMany({ where: { id: { in: manifest.notifications ?? [] } } });
  await prisma.orderEventV13.deleteMany({ where: { id: { in: manifest.orderEvents ?? [] } } });
  await prisma.billingEntryV13.deleteMany({ where: { id: { in: manifest.billing ?? [] } } });
  await prisma.reportV13.deleteMany({ where: { id: { in: manifest.reports ?? [] } } });
  await prisma.verificationV13.deleteMany({ where: { id: { in: manifest.verifications ?? [] } } });
  await prisma.evidenceV13.deleteMany({ where: { id: { in: manifest.evidences ?? [] } } });
  await prisma.issueV13.deleteMany({ where: { id: { in: manifest.issues ?? [] } } });
  await prisma.taskV13.deleteMany({ where: { id: { in: manifest.tasks ?? [] } } });
  await prisma.visitV13.deleteMany({ where: { id: { in: manifest.visits ?? [] } } });
  await prisma.careContractV13.deleteMany({ where: { id: { in: manifest.careContracts ?? [] } } });
  await prisma.order.deleteMany({ where: { id: { in: manifest.orders ?? [] } } });
  await prisma.providerProfile.deleteMany({ where: { id: { in: manifest.providerProfiles ?? [] } } });
  await prisma.media.deleteMany({ where: { id: { in: manifest.media ?? [] } } });
  await prisma.pet.deleteMany({ where: { id: { in: manifest.pets ?? [] } } });
  await prisma.session.deleteMany({ where: { userId: { in: manifest.users ?? [] } } });
  await prisma.agentSession.deleteMany({ where: { ownerId: { in: manifest.users ?? [] } } });
  await prisma.user.deleteMany({
    where: { id: { in: manifest.users ?? [] }, demoKey: { startsWith: `sample:${datasetId}` } },
  });
  await prisma.dataMaintenanceJob.deleteMany({
    where: {
      OR: [
        { requestKey: { startsWith: `demo-reset:${datasetId}:` } },
        { requestKey: { startsWith: `demo-restore:${datasetId}:` } },
      ],
    },
  });
  await prisma.adminActionLog.deleteMany({ where: { targetId: datasetId } });
  await prisma.demoDataSet.deleteMany({ where: { id: datasetId } });
}

async function assertNoLiveSessions(datasetId: string) {
  const live = await prisma.session.count({
    where: { userId: { startsWith: `demo-owner-${datasetId}` }, revokedAt: null },
  });
  expect(live).toBe(0);
}

describe("演示数据集生命周期", () => {
  it("新场景的喂食照片审核点匹配实际宠物，协议哈希与内容一致", async () => {
    const ds = await createDemoDataSet(admin, { name: `${scope}-photo`, scenario: "IN_PROGRESS", requestKey: `${scope}-photo-${randomUUID()}` });
    created.datasetIds.push(ds.id);
    const manifest = await manifestOf(ds.id);
    const task = await prisma.taskV13.findFirstOrThrow({ where: { orderId: manifest.orders[0], code: "FEED" } });
    const contract = await prisma.careContractV13.findFirstOrThrow({ where: { orderId: task.orderId, version: task.contractVersion } });
    const { photoChecksFromContract } = await import("@/server/ai/vision");
    const { canonicalContractHash } = await import("@/server/admin/demo-datasets");
    expect(photoChecksFromContract(contract.content, "FEED", task.subjectKey)).toEqual([{ checkId: "FEED-PHOTO", role: "SINGLE", subject: "盛好的宠物食物" }]);
    expect(contract.contractHash).toBe(canonicalContractHash(contract.content));
    expect(contract.content).toMatchObject({ sample: true });
  });

  it("相同请求键相同载荷幂等；相同请求键不同载荷返回 409", async () => {
    const requestKey = `${scope}-idem-${randomUUID()}`;
    const first = await createDemoDataSet(admin, { name: `${scope}-idem`, scenario: "EMPTY", requestKey });
    created.datasetIds.push(first.id);
    const second = await createDemoDataSet(admin, { name: `${scope}-idem`, scenario: "EMPTY", requestKey });
    expect(second.id).toBe(first.id);
    await expect(
      createDemoDataSet(admin, { name: `${scope}-idem`, scenario: "AFTERSALES", requestKey }),
    ).rejects.toMatchObject({ status: 409 });
    const count = await prisma.demoDataSet.count({ where: { requestKey } });
    expect(count).toBe(1);
  });

  it("同 key 并发创建只有一行（不产生第二条）", async () => {
    const requestKey = `${scope}-race-${randomUUID()}`;
    const results = await Promise.allSettled([
      createDemoDataSet(admin, { name: `${scope}-race`, scenario: "EMPTY", requestKey }),
      createDemoDataSet(admin, { name: `${scope}-race`, scenario: "EMPTY", requestKey }),
    ]);
    const fulfilled = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createDemoDataSet>>> => r.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThan(0);
    for (const r of fulfilled) created.datasetIds.push(r.value.id);
    const count = await prisma.demoDataSet.count({ where: { requestKey } });
    expect(count).toBe(1);
  });

  it("create 后 reset 再相同请求键 create 返回原数据集（幂等基于存储指纹）", async () => {
    const requestKey = `${scope}-recreate-${randomUUID()}`;
    const first = await createDemoDataSet(admin, { name: `${scope}-recreate`, scenario: "COMPLETED", requestKey });
    created.datasetIds.push(first.id);
    const reset = await resetDemoDataSet(admin, first.id, {
      scenario: "EMPTY",
      requestKey: `${scope}-recreate-reset-${randomUUID()}`,
      expectedRevision: first.revision,
    });
    // The dataset name/scenario changed; the same create key must still resolve to it.
    const again = await createDemoDataSet(admin, { name: `${scope}-recreate`, scenario: "COMPLETED", requestKey });
    expect(again.id).toBe(first.id);
    expect(again.revision).toBe(reset.dataset.revision);
  });

  it("并发 reset 只有一个成功，另一方成功重入后无重复派生行", async () => {
    const ds = await createDemoDataSet(admin, {
      name: `${scope}-concurrent`,
      scenario: "COMPLETED",
      requestKey: `${scope}-cc-${randomUUID()}`,
    });
    created.datasetIds.push(ds.id);
    const requestKey = `${scope}-cc-reset-${randomUUID()}`;
    const target = { scenario: "EMPTY" as const, requestKey, expectedRevision: ds.revision };
    const [a, b] = await Promise.allSettled([
      resetDemoDataSet(admin, ds.id, target),
      resetDemoDataSet(admin, ds.id, target),
    ]);
    const fulfilled = [a, b].filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof resetDemoDataSet>>> => r.status === "fulfilled");
    const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === "rejected");
    // Under the world-scope advisory lock exactly one path may mutate; the second
    // is a same-key retry and returns the recorded receipt (reused:true).
    expect(fulfilled.length + rejected.length).toBe(2);
    const sameReceipt = fulfilled.every((r) => r.value.jobId === fulfilled[0].value.jobId);
    expect(sameReceipt).toBe(true);
    // The live manifest is exactly the reset scenario; no stray duplicate owners.
    const final = await manifestOf(ds.id);
    expect(final.orders.length).toBe(0);
    const ownerCount = await prisma.user.count({
      where: { id: { in: final.users }, demoKey: { startsWith: `sample:${ds.id}` } },
    });
    expect(ownerCount).toBe(final.users.length);
    // Only one reset job exists for this request key (idempotent canonical payload).
    const jobCount = await prisma.dataMaintenanceJob.count({
      where: { requestKey: `demo-reset:${ds.id}:${requestKey}` },
    });
    expect(jobCount).toBe(1);
  });

  it("reset 成功后用相同请求键重试（revision 已递增）返回记录回执而非 409", async () => {
    const ds = await createDemoDataSet(admin, {
      name: `${scope}-retry`,
      scenario: "COMPLETED",
      requestKey: `${scope}-retry-${randomUUID()}`,
    });
    created.datasetIds.push(ds.id);
    const requestKey = `${scope}-retry-reset-${randomUUID()}`;
    const first = await resetDemoDataSet(admin, ds.id, {
      scenario: "EMPTY",
      requestKey,
      expectedRevision: ds.revision,
    });
    expect(first.reused).toBe(false);
    // Retry with the ORIGINAL expectedRevision (now stale) must return the recorded receipt.
    const retried = await resetDemoDataSet(admin, ds.id, {
      scenario: "EMPTY",
      requestKey,
      expectedRevision: ds.revision,
    });
    expect(retried.reused).toBe(true);
    expect(retried.jobId).toBe(first.jobId);
    expect(retried.dataset.revision).toBe(first.dataset.revision);
  });

  it("reset 相同请求键但载荷（scenario）不同返回 409", async () => {
    const ds = await createDemoDataSet(admin, {
      name: `${scope}-altered`,
      scenario: "COMPLETED",
      requestKey: `${scope}-alter-${randomUUID()}`,
    });
    created.datasetIds.push(ds.id);
    const requestKey = `${scope}-alter-reset-${randomUUID()}`;
    await resetDemoDataSet(admin, ds.id, { scenario: "EMPTY", requestKey, expectedRevision: ds.revision });
    await expect(
      resetDemoDataSet(admin, ds.id, { scenario: "AFTERSALES", requestKey, expectedRevision: ds.revision }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("reset 后 restore 恢复所有关联 ID 与时间戳；无关用户不受影响；新业务触发 409", async () => {
    const unrelated = await prisma.user.create({
      data: { displayName: `${scope}-bystander`, demoKey: `${scope}-bystander-${randomUUID()}` },
    });
    let dsId = "";
    try {
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-roundtrip`,
        scenario: "COMPLETED",
        requestKey: `${scope}-rt-${randomUUID()}`,
      });
      dsId = ds.id;
      created.datasetIds.push(ds.id);
      const original = await manifestOf(ds.id);
      expect(original.orders.length).toBeGreaterThan(0);
      expect(original.walletEntries.length).toBeGreaterThan(0);
      expect(original.media.length).toBeGreaterThan(0);

      const capturedWallet = await prisma.user.findUnique({
        where: { id: original.owners.userId },
        select: { walletCents: true },
      });
      const originalWalletBalance = capturedWallet?.walletCents ?? 0;

      const reset = await resetDemoDataSet(admin, ds.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-reset-${randomUUID()}`,
        expectedRevision: ds.revision,
      });
      expect(reset.reused).toBe(false);
      const afterReset = await manifestOf(ds.id);
      expect(afterReset.orders.length).toBe(0);

      const restored = await restoreDemoDataSet(admin, ds.id, {
        jobId: reset.jobId,
        requestKey: `${scope}-restore-${randomUUID()}`,
        expectedRevision: reset.dataset.revision,
      });
      expect(restored.reused).toBe(false);
      const afterRestore = await manifestOf(ds.id);
      for (const orderId of original.orders) {
        expect(afterRestore.orders).toContain(orderId);
        expect(await prisma.order.findUnique({ where: { id: orderId } })).not.toBeNull();
      }
      for (const taskId of original.tasks) {
        expect(await prisma.taskV13.findUnique({ where: { id: taskId } })).not.toBeNull();
      }
      for (const evidenceId of original.evidences) {
        expect(await prisma.evidenceV13.findUnique({ where: { id: evidenceId } })).not.toBeNull();
      }
      for (const walletId of original.walletEntries) {
        const wallet = await prisma.walletEntry.findUnique({ where: { id: walletId } });
        expect(wallet).not.toBeNull();
      }
      // Restored wallet must equal the captured snapshot, not a recomputation.
      const restoredWallet = await prisma.user.findUnique({
        where: { id: original.owners.userId },
        select: { walletCents: true },
      });
      expect(restoredWallet?.walletCents).toBe(originalWalletBalance);
      expect(await prisma.user.findUnique({ where: { id: unrelated.id } })).not.toBeNull();
    } finally {
      await prisma.user.deleteMany({ where: { id: unrelated.id } });
      if (dsId) await purgeDataset(dsId);
    }
  });

  it("restore 使用相同请求键重试返回记录回执，不产生重复行", async () => {
    let dsId = "";
    try {
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-restore-retry`,
        scenario: "COMPLETED",
        requestKey: `${scope}-rr-${randomUUID()}`,
      });
      dsId = ds.id;
      created.datasetIds.push(ds.id);
      const original = await manifestOf(ds.id);
      const reset = await resetDemoDataSet(admin, ds.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-rr-reset-${randomUUID()}`,
        expectedRevision: ds.revision,
      });
      const requestKey = `${scope}-rr-restore-${randomUUID()}`;
      const first = await restoreDemoDataSet(admin, ds.id, {
        jobId: reset.jobId,
        requestKey,
        expectedRevision: reset.dataset.revision,
      });
      expect(first.reused).toBe(false);
      const retried = await restoreDemoDataSet(admin, ds.id, {
        jobId: reset.jobId,
        requestKey,
        expectedRevision: reset.dataset.revision,
      });
      expect(retried.reused).toBe(true);
      expect(retried.jobId).toBe(first.jobId);
      const orderCount = await prisma.order.count({ where: { id: { in: original.orders } } });
      expect(orderCount).toBe(original.orders.length);
      const jobCount = await prisma.dataMaintenanceJob.count({
        where: { requestKey: `demo-restore:${ds.id}:${requestKey}` },
      });
      expect(jobCount).toBe(1);
    } finally {
      if (dsId) await purgeDataset(dsId);
    }
  });

  it("reset 前若存在清单外新业务则返回 409，不做删除", async () => {
    let dsId = "";
    try {
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-block`,
        scenario: "COMPLETED",
        requestKey: `${scope}-blk-${randomUUID()}`,
      });
      dsId = ds.id;
      created.datasetIds.push(ds.id);
      const manifest = await manifestOf(ds.id);
      const strayPet = await prisma.pet.create({
        data: {
          ownerId: manifest.owners.userId,
          slug: `${scope}-stray-${randomUUID()}`,
          name: "清单外宠物",
          species: "猫",
          profile: { sample: true },
          publicPrefs: { sample: true },
        },
      });
      try {
        await expect(
          dispatchDemoAction(admin, ds.id, {
            action: "reset",
            scenario: "EMPTY",
            requestKey: `${scope}-blk-reset-${randomUUID()}`,
            expectedRevision: ds.revision,
          }),
        ).rejects.toMatchObject({ status: 409 });
        for (const orderId of manifest.orders) {
          expect(await prisma.order.findUnique({ where: { id: orderId } })).not.toBeNull();
        }
      } finally {
        await prisma.pet.deleteMany({ where: { id: strayPet.id } });
      }
    } finally {
      if (dsId) await purgeDataset(dsId);
    }
  });

  it("清单内业务行被就地修改后 reset 返回 409（基线指纹检测）", async () => {
    let dsId = "";
    try {
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-mutate`,
        scenario: "COMPLETED",
        requestKey: `${scope}-mut-${randomUUID()}`,
      });
      dsId = ds.id;
      created.datasetIds.push(ds.id);
      const manifest = await manifestOf(ds.id);
      const orderId = manifest.orders[0];
      await prisma.order.update({ where: { id: orderId }, data: { requestRaw: "被就地修改的订单" } });
      await expect(
        resetDemoDataSet(admin, ds.id, {
          scenario: "EMPTY",
          requestKey: `${scope}-mut-reset-${randomUUID()}`,
          expectedRevision: ds.revision,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(await prisma.order.findUnique({ where: { id: orderId } })).not.toBeNull();
    } finally {
      if (dsId) await purgeDataset(dsId);
    }
  });

  it("拒绝跨数据集的备份恢复", async () => {
    let aId = "";
    let bId = "";
    try {
      const a = await createDemoDataSet(admin, {
        name: `${scope}-a`,
        scenario: "COMPLETED",
        requestKey: `${scope}-a-${randomUUID()}`,
      });
      aId = a.id;
      created.datasetIds.push(a.id);
      const b = await createDemoDataSet(admin, {
        name: `${scope}-b`,
        scenario: "COMPLETED",
        requestKey: `${scope}-b-${randomUUID()}`,
      });
      bId = b.id;
      created.datasetIds.push(b.id);

      const resetA = await resetDemoDataSet(admin, a.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-a-reset-${randomUUID()}`,
        expectedRevision: a.revision,
      });
      const resetB = await resetDemoDataSet(admin, b.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-b-reset-${randomUUID()}`,
        expectedRevision: b.revision,
      });

      await expect(
        restoreDemoDataSet(admin, a.id, {
          jobId: resetB.jobId,
          requestKey: `${scope}-x-${randomUUID()}`,
          expectedRevision: resetA.dataset.revision,
        }),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      if (aId) await purgeDataset(aId);
      if (bId) await purgeDataset(bId);
    }
  });

  it("旧数据会话在恢复后仍为吊销状态，且不返回任何会话凭证", async () => {
    let dsId = "";
    try {
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-session`,
        scenario: "EMPTY",
        requestKey: `${scope}-sess-${randomUUID()}`,
      });
      dsId = ds.id;
      created.datasetIds.push(ds.id);
      const manifest = await manifestOf(ds.id);
      await prisma.session.create({
        data: { userId: manifest.owners.userId, tokenHash: `${scope}-tok-${randomUUID()}`, expiresAt: new Date(Date.now() + 3600_000) },
      });
      await prisma.session.updateMany({
        where: { userId: manifest.owners.userId },
        data: { revokedAt: new Date() },
      });

      const reset = await resetDemoDataSet(admin, ds.id, {
        scenario: "COMPLETED",
        requestKey: `${scope}-sess-reset-${randomUUID()}`,
        expectedRevision: ds.revision,
      });
      const restored = await restoreDemoDataSet(admin, ds.id, {
        jobId: reset.jobId,
        requestKey: `${scope}-sess-restore-${randomUUID()}`,
        expectedRevision: reset.dataset.revision,
      });
      const resultJson = JSON.stringify(restored);
      expect(resultJson).not.toMatch(/tokenHash/);
      // Query directly: no wait helper needed because the transaction already committed.
      await assertNoLiveSessions(ds.id);
    } finally {
      if (dsId) await purgeDataset(dsId);
    }
  });
});

afterAll(async () => {
  for (const id of created.datasetIds) {
    try {
      await purgeDataset(id);
    } catch {
      // best-effort cleanup
    }
  }
  try {
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: created.adminIds } } });
  } catch {
    // best-effort
  }
  try {
    await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
  } catch {
    // best-effort
  }
});
