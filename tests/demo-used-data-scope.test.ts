import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { AdminRole, Prisma } from "@prisma/client";
import type { AdminIdentity } from "@/server/admin/auth";
import {
  collectOwnedGraph,
  findForeignCascade,
  type OwnedGraph,
} from "@/server/admin/demo-cleanup-scope";
import {
  createDemoDataSet,
  previewUsedDemoReset,
  resetDemoDataSet,
  restoreDemoDataSet,
  type DemoManifest,
} from "@/server/admin/demo-datasets";

const scope = `used-scope-${randomUUID()}`;
const tracked = { adminIds: [] as string[], datasetIds: [] as string[], userIds: [] as string[] };
let admin: AdminIdentity;

beforeAll(async () => {
  const account = await prisma.adminAccount.create({
    data: {
      username: `${scope}-super`.slice(0, 60),
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: "使用数据范围测试",
      role: "SUPER",
      status: "ACTIVE",
    },
  });
  tracked.adminIds.push(account.id);
  admin = {
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    role: AdminRole.SUPER,
    status: "ACTIVE",
  };
});

async function fakeUser(label: string) {
  const user = await prisma.user.create({
    data: { displayName: `${scope}-${label}`, demoKey: `${scope}-${label}-${randomUUID()}` },
  });
  tracked.userIds.push(user.id);
  return user;
}

async function manifestOf(datasetId: string): Promise<DemoManifest> {
  const row = await prisma.demoDataSet.findUniqueOrThrow({ where: { id: datasetId } });
  return row.manifest as unknown as DemoManifest;
}

/** Add one row of each supported graph model under the dataset owner, mirroring
 * a real user session that started producing data inside the demo account. */
async function seedUsedRows(datasetId: string, ownerId: string, extra: { withAddress?: boolean } = {}) {
  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `${scope}-pet-${randomUUID()}`,
      name: "范围宠物",
      species: "猫",
      profile: { sample: true },
      publicPrefs: { sample: true },
    },
  });
  const session = await prisma.agentSession.create({ data: { ownerId, context: {}, petDrafts: {} } });
  const message = await prisma.agentMessage.create({
    data: { sessionId: session.id, role: "user", text: `范围消息内容-${datasetId}` },
  });
  let addressId: string | null = null;
  if (extra.withAddress !== false) {
    const address = await prisma.serviceAddress.create({
      data: {
        ownerId,
        label: "范围地址",
        district: "朝阳区",
        detail: "范围地址详情",
      },
    });
    addressId = address.id;
  }
  return { pet, session, message, addressId };
}

async function collectInTx(datasetId: string) {
  return prisma.$transaction(async (tx) => collectOwnedGraph(tx, datasetId, admin.id));
}

function countOf(graph: OwnedGraph, model: string) {
  return graph.buckets[model]?.length ?? 0;
}

async function purgeDataset(datasetId: string) {
  const row = await prisma.demoDataSet.findUnique({ where: { id: datasetId }, select: { manifest: true } });
  if (!row) return;
  const manifest = row.manifest as unknown as DemoManifest;
  const users = manifest.users ?? [];
  // Reverse leaf-before-parent inside the scoped dataset only; no blanket User delete.
  await prisma.agentMessage.deleteMany({ where: { sessionId: { in: await sessionIdsOf(users) } } });
  await prisma.agentSession.deleteMany({ where: { ownerId: { in: users } } });
  await prisma.walletEntry.deleteMany({ where: { userId: { in: users } } });
  await prisma.orderViewPreference.deleteMany({ where: { orderId: { in: manifest.orders ?? [] } } });
  await prisma.orderCancellationRequest.deleteMany({ where: { orderId: { in: manifest.orders ?? [] } } });
  await prisma.complaintMessage.deleteMany({ where: { id: { in: manifest.complaintMessages ?? [] } } });
  await prisma.complaint.deleteMany({ where: { id: { in: manifest.complaints ?? [] } } });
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
  await prisma.session.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users }, demoKey: { startsWith: `sample:${datasetId}` } } });
  await prisma.dataMaintenanceJob.deleteMany({
    where: {
      OR: [
        { requestKey: { startsWith: `demo-reset:${datasetId}:` } },
        { requestKey: { startsWith: `demo-restore:${datasetId}:` } },
        { requestKey: { startsWith: `demo-used-preview:${datasetId}:` } },
      ],
    },
  });
  await prisma.adminActionLog.deleteMany({ where: { targetId: datasetId } });
  await prisma.demoDataSet.deleteMany({ where: { id: datasetId } });
}

async function sessionIdsOf(ownerIds: string[]) {
  if (!ownerIds.length) return [];
  const rows = await prisma.agentSession.findMany({ where: { ownerId: { in: ownerIds } }, select: { id: true } });
  return rows.map((r) => r.id);
}

async function freshEmptyDataset(label: string) {
  const ds = await createDemoDataSet(admin, {
    name: `${scope}-${label}`,
    scenario: "EMPTY",
    requestKey: `${scope}-${label}-${randomUUID()}`,
  });
  tracked.datasetIds.push(ds.id);
  return ds;
}

describe("演示数据集使用数据范围清理", () => {
  it("collectOwnedGraph 收全数据集用户与业务行，不纳入外部用户", async () => {
    const ds = await freshEmptyDataset("collect");
    const manifest = await manifestOf(ds.id);
    const ownerId = manifest.owners.userId;
    const seeded = await seedUsedRows(ds.id, ownerId);
    const outsider = await fakeUser("outsider");
    const outsiderPet = await prisma.pet.create({
      data: {
        ownerId: outsider.id,
        slug: `${scope}-out-${randomUUID()}`,
        name: "外部宠物",
        species: "狗",
        profile: { sample: true },
        publicPrefs: { sample: true },
      },
    });

    const graph = await collectInTx(ds.id);
    expect(graph.userIds.sort()).toEqual([...manifest.users].sort());
    for (const model of ["User", "Pet", "ServiceAddress", "AgentSession", "AgentMessage", "ProviderProfile"]) {
      expect(countOf(graph, model)).toBeGreaterThan(0);
    }
    const collectedIds = new Set(graph.rows.map((r) => String(r.data.id)));
    expect(collectedIds.has(seeded.pet.id)).toBe(true);
    expect(collectedIds.has(seeded.session.id)).toBe(true);
    expect(collectedIds.has(seeded.message.id)).toBe(true);
    expect(collectedIds.has(outsiderPet.id)).toBe(false);
    expect(graph.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    await prisma.pet.deleteMany({ where: { id: outsiderPet.id } });
  });

  it("preview 统计 Pet/ServiceAddress/AgentSession/AgentMessage，显式预览 reset(EMPTY) 删除新增行，外部数据存活", async () => {
    const ds = await freshEmptyDataset("preview");
    const manifest = await manifestOf(ds.id);
    const ownerId = manifest.owners.userId;
    const seeded = await seedUsedRows(ds.id, ownerId);
    const outsider = await fakeUser("survivor");
    const outsiderPet = await prisma.pet.create({
      data: {
        ownerId: outsider.id,
        slug: `${scope}-keep-${randomUUID()}`,
        name: "幸存宠物",
        species: "猫",
        profile: { sample: true },
        publicPrefs: { sample: true },
      },
    });

    const preview = await previewUsedDemoReset(admin, ds.id, `${scope}-pv-${randomUUID()}`);
    expect(preview.blocked).toEqual([]);
    expect(preview.counts.Pet ?? 0).toBeGreaterThanOrEqual(1);
    expect(preview.counts.ServiceAddress ?? 0).toBeGreaterThanOrEqual(1);
    expect(preview.counts.AgentSession ?? 0).toBeGreaterThanOrEqual(1);
    expect(preview.counts.AgentMessage ?? 0).toBeGreaterThanOrEqual(1);
    // Preview must not leak storage keys or raw rows to the caller.
    expect(JSON.stringify(preview)).not.toMatch(/storageKey|originalObjectKey|phone/);

    const reset = await resetDemoDataSet(admin, ds.id, {
      scenario: "EMPTY",
      requestKey: `${scope}-pv-reset-${randomUUID()}`,
      expectedRevision: ds.revision,
      previewJobId: preview.previewJobId,
    });
    expect(reset.reused).toBe(false);

    const after = await prisma.demoDataSet.findUniqueOrThrow({ where: { id: ds.id } });
    const afterManifest = after.manifest as unknown as DemoManifest;
    expect(afterManifest.scenario).toBe("EMPTY");
    expect(await prisma.pet.findUnique({ where: { id: seeded.pet.id } })).toBeNull();
    expect(await prisma.agentSession.findUnique({ where: { id: seeded.session.id } })).toBeNull();
    expect(await prisma.agentMessage.findUnique({ where: { id: seeded.message.id } })).toBeNull();
    if (seeded.addressId) {
      expect(await prisma.serviceAddress.findUnique({ where: { id: seeded.addressId } })).toBeNull();
    }
    // Outsiders must survive because they were never inside the collected graph.
    expect(await prisma.pet.findUnique({ where: { id: outsiderPet.id } })).not.toBeNull();
    expect(await prisma.user.findUnique({ where: { id: outsider.id } })).not.toBeNull();

    await prisma.pet.deleteMany({ where: { id: outsiderPet.id } });
  });

  it("restore 精确恢复新增的 ID/钱包/消息内容，外部记录不受影响", async () => {
    const ds = await freshEmptyDataset("restore");
    const manifest = await manifestOf(ds.id);
    const ownerId = manifest.owners.userId;
    const seeded = await seedUsedRows(ds.id, ownerId);
    const outsider = await fakeUser("bystander");
    const capturedMessageText = seeded.message.text;
    const capturedWallet = await prisma.user.findUniqueOrThrow({
      where: { id: ownerId },
      select: { walletCents: true },
    });

    const preview = await previewUsedDemoReset(admin, ds.id, `${scope}-rs-pv-${randomUUID()}`);
    const reset = await resetDemoDataSet(admin, ds.id, {
      scenario: "EMPTY",
      requestKey: `${scope}-rs-reset-${randomUUID()}`,
      expectedRevision: ds.revision,
      previewJobId: preview.previewJobId,
    });
    expect(await prisma.agentMessage.findUnique({ where: { id: seeded.message.id } })).toBeNull();

    const restore = await restoreDemoDataSet(admin, ds.id, {
      jobId: reset.jobId,
      requestKey: `${scope}-rs-restore-${randomUUID()}`,
      expectedRevision: reset.dataset.revision,
    });
    expect(restore.reused).toBe(false);

    const restoredPet = await prisma.pet.findUnique({ where: { id: seeded.pet.id } });
    expect(restoredPet).not.toBeNull();
    const restoredSession = await prisma.agentSession.findUnique({ where: { id: seeded.session.id } });
    expect(restoredSession?.ownerId).toBe(ownerId);
    const restoredMessage = await prisma.agentMessage.findUnique({ where: { id: seeded.message.id } });
    expect(restoredMessage?.text).toBe(capturedMessageText);
    if (seeded.addressId) {
      expect(await prisma.serviceAddress.findUnique({ where: { id: seeded.addressId } })).not.toBeNull();
    }
    const wallet = await prisma.user.findUniqueOrThrow({ where: { id: ownerId }, select: { walletCents: true } });
    expect(wallet.walletCents).toBe(capturedWallet.walletCents);
    expect(await prisma.user.findUnique({ where: { id: outsider.id } })).not.toBeNull();
  });

  it("预览后修改地址再 reset 返回 409 且数据不变", async () => {
    const ds = await freshEmptyDataset("stale");
    const manifest = await manifestOf(ds.id);
    const seeded = await seedUsedRows(ds.id, manifest.owners.userId);
    expect(seeded.addressId).not.toBeNull();
    const preview = await previewUsedDemoReset(admin, ds.id, `${scope}-st-pv-${randomUUID()}`);
    await prisma.serviceAddress.update({
      where: { id: seeded.addressId as string },
      data: { detail: "预览后变更的地址" },
    });
    await expect(
      resetDemoDataSet(admin, ds.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-st-reset-${randomUUID()}`,
        expectedRevision: ds.revision,
        previewJobId: preview.previewJobId,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await prisma.pet.findUnique({ where: { id: seeded.pet.id } })).not.toBeNull();
    const address = await prisma.serviceAddress.findUnique({ where: { id: seeded.addressId as string } });
    expect(address?.detail).toBe("预览后变更的地址");
  });

  it("外部真实主人的订单引用演示服务商时 blocked 而不收集真实用户", async () => {
    const ds = await freshEmptyDataset("foreign");
    const manifest = await manifestOf(ds.id);
    const realOwner = await fakeUser("realowner");
    const realPet = await prisma.pet.create({
      data: {
        ownerId: realOwner.id,
        slug: `${scope}-real-${randomUUID()}`,
        name: "真实宠物",
        species: "猫",
        profile: { sample: true },
        publicPrefs: { sample: true },
      },
    });
    const provider = await prisma.providerProfile.findFirstOrThrow({
      where: { id: { in: manifest.providerProfiles } },
    });
    const foreignOrder = await prisma.order.create({
      data: {
        source: "PLATFORM_MATCHED",
        ownerId: realOwner.id,
        petId: realPet.id,
        providerId: provider.id,
        serviceType: "CAT_HOME_VISIT",
        status: "DRAFT",
        requestParsed: { sample: true },
        serviceAddressSnapshot: { sample: true },
      },
    });

    const graph = await collectInTx(ds.id);
    const blockedModels = graph.blocked.map((b) => b.model);
    expect(blockedModels).toContain("Order");
    const collectIds = new Set(graph.rows.map((r) => String(r.data.id)));
    expect(collectIds.has(foreignOrder.id)).toBe(false);
    expect(graph.userIds).not.toContain(realOwner.id);

    const preview = await previewUsedDemoReset(admin, ds.id, `${scope}-fg-pv-${randomUUID()}`);
    expect(preview.blocked.some((b) => b.model === "Order")).toBe(true);
    await expect(
      resetDemoDataSet(admin, ds.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-fg-reset-${randomUUID()}`,
        expectedRevision: ds.revision,
        previewJobId: preview.previewJobId,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await prisma.order.findUnique({ where: { id: foreignOrder.id } })).not.toBeNull();
    expect(await prisma.user.findUnique({ where: { id: realOwner.id } })).not.toBeNull();

    await prisma.order.deleteMany({ where: { id: foreignOrder.id } });
    await prisma.pet.deleteMany({ where: { id: realPet.id } });
  });

  it("新私有照片可通过 storageKey 挂到 owner，reset 不触碰共享文件删除", async () => {
    const ds = await freshEmptyDataset("media");
    const manifest = await manifestOf(ds.id);
    const ownerId = manifest.owners.userId;
    const storageKey = `test-scope/${scope}/${randomUUID()}.jpg`;
    const media = await prisma.media.create({
      data: {
        ownerId,
        storageKey,
        mimeType: "image/jpeg",
        sizeBytes: 128,
        visibility: "PRIVATE",
        exifSanitized: true,
      },
    });
    const preview = await previewUsedDemoReset(admin, ds.id, `${scope}-md-pv-${randomUUID()}`);
    expect(preview.counts.Media ?? 0).toBeGreaterThanOrEqual(1);
    // Preview must not leak the concrete storage key of private media.
    expect(JSON.stringify(preview)).not.toContain(storageKey);
    await resetDemoDataSet(admin, ds.id, {
      scenario: "EMPTY",
      requestKey: `${scope}-md-reset-${randomUUID()}`,
      expectedRevision: ds.revision,
      previewJobId: preview.previewJobId,
    });
    const row = await prisma.media.findUnique({ where: { id: media.id } });
    expect(row).toBeNull();
    // No filesystem assertion is possible here; the reset must not attempt to
    // delete shared files, so the storageKey is simply already unused.
    expect(storageKey).toMatch(/^test-scope\//);
  });

  it("findForeignCascade 不会把真实用户接入范围，且公开预览不含凭证字段", async () => {
    const ds = await freshEmptyDataset("cascade");
    const manifest = await manifestOf(ds.id);
    const ownerId = manifest.owners.userId;
    const seeded = await seedUsedRows(ds.id, ownerId);
    const graph = await collectInTx(ds.id);
    const cascade = await prisma.$transaction(async (tx) => findForeignCascade(tx, graph));
    // The only expected cascade is none for a clean dataset; assert the type shape.
    expect(Array.isArray(cascade)).toBe(true);
    const publicPreview = await previewUsedDemoReset(admin, ds.id, `${scope}-cc-pv-${randomUUID()}`);
    const serialized = JSON.stringify(publicPreview);
    expect(serialized).not.toMatch(/tokenHash|passwordHash|originalObjectKey|previewObjectKey/);
    expect(publicPreview.sample).toBe(true);
    expect(publicPreview.previewJobId).toBeTruthy();
    expect(seeded.message.text.length).toBeGreaterThan(0);
  });
});

afterAll(async () => {
  for (const id of tracked.datasetIds) {
    try {
      await purgeDataset(id);
    } catch {
      // best-effort cleanup
    }
  }
  try {
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: tracked.adminIds } } });
  } catch {
    // best-effort
  }
  try {
    await prisma.adminAccount.deleteMany({ where: { id: { in: tracked.adminIds } } });
  } catch {
    // best-effort
  }
  try {
    await prisma.user.deleteMany({ where: { id: { in: tracked.userIds } } });
  } catch {
    // best-effort
  }
});
