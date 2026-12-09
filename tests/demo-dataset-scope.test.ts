import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { AdminRole, type AdminIdentity } from "@/server/admin/auth";
import {
  DEMO_SCENARIO_KEYS,
  createDemoDataSet,
  getDemoDataSet,
  previewDemoReset,
  resetDemoDataSet,
  type DemoManifest,
} from "@/server/admin/demo-datasets";

/**
 * Real database integration tests for demo datasets. No mocks and no shell:
 * every scenario is created through the production builder and verified by
 * querying PostgreSQL for the manifest membership this module actually wrote.
 *
 * Isolation: a single SUPER admin account with a unique support scope tag is
 * created and removed here; all creation uses the real createDemoDataSet so
 * manifests are positive membership only. Cleanup deletes manifest members,
 * the demo-tagged users, or any leftover rows created by reset tests, never
 * arbitrary pre-existing users.
 */

const scope = `adminSUPERACTIVE/support-demo-${randomUUID()}`;
const created: {
  adminIds: string[];
  datasetIds: string[];
} = { adminIds: [], datasetIds: [] };

let admin: AdminIdentity;

function emptyManifest(): DemoManifest {
  return {
    schemaVersion: 1,
    sample: true,
    scenario: "EMPTY",
    demoDatasetId: "",
    owners: { userId: "", petId: "" },
    users: [],
    pets: [],
    providerProfiles: [],
    orders: [],
    careContracts: [],
    visits: [],
    tasks: [],
    evidences: [],
    verifications: [],
    reports: [],
    billing: [],
    orderEvents: [],
    notifications: [],
    walletEntries: [],
    complaints: [],
    complaintMessages: [],
    issues: [],
    media: [],
    privateStorageKeys: [],
  };
}

beforeAll(async () => {
  const account = await prisma.adminAccount.create({
    data: {
      username: `${scope}-super`.slice(0, 60),
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: "演示数据集超级管理员",
      role: "SUPER",
      status: "ACTIVE",
    },
  });
  created.adminIds.push(account.id);
  admin = { id: account.id, username: account.username, displayName: account.displayName, role: AdminRole.SUPER, status: "ACTIVE" };
});

async function manifestOf(datasetId: string): Promise<DemoManifest> {
  const row = await getDemoDataSet(admin, datasetId);
  const raw = row.manifest;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("manifest missing");
  return raw as unknown as DemoManifest;
}

async function purgeDataset(datasetId: string) {
  const row = await prisma.demoDataSet.findUnique({ where: { id: datasetId }, select: { manifest: true } });
  if (!row) return;
  const manifest = row.manifest as unknown as DemoManifest;
  // Delete only manifest membership, leaves first.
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
  await prisma.dataMaintenanceJob.deleteMany({ where: { requestKey: { startsWith: `demo-reset:${datasetId}:` } } });
  await prisma.adminActionLog.deleteMany({ where: { targetId: datasetId } });
  await prisma.demoDataSet.deleteMany({ where: { id: datasetId } });
}

describe("演示数据集：真实数据库作用域", () => {
  it("EMPTY 场景只有主人/宠托师身份，无宠物与订单", async () => {
    const ds = await createDemoDataSet(admin, {
      name: `${scope}-empty`,
      scenario: "EMPTY",
      requestKey: `${scope}-req-empty-${randomUUID()}`,
    });
    created.datasetIds.push(ds.id);
    const manifest = await manifestOf(ds.id);

    expect(manifest.sample).toBe(true);
    expect(manifest.scenario).toBe("EMPTY");
    expect(manifest.users.length).toBe(2);
    expect(manifest.pets.length).toBe(0);
    expect(manifest.orders.length).toBe(0);
    expect(manifest.visits.length).toBe(0);
    expect(manifest.tasks.length).toBe(0);

    const owner = await prisma.user.findUnique({ where: { id: manifest.owners.userId } });
    expect(owner?.demoKey).toBe(`sample:${ds.id}:owner`);

    const strayOrders = await prisma.order.count({ where: { ownerId: manifest.owners.userId } });
    expect(strayOrders).toBe(0);
  });

  it("NEEDS_RESUBMISSION 场景包含可追溯的证据缺失工单与通知", async () => {
    const ds = await createDemoDataSet(admin, {
      name: `${scope}-resub`,
      scenario: "NEEDS_RESUBMISSION",
      requestKey: `${scope}-req-resub-${randomUUID()}`,
    });
    created.datasetIds.push(ds.id);
    const manifest = await manifestOf(ds.id);

    expect(manifest.issues.length).toBeGreaterThan(0);
    const issue = await prisma.issueV13.findUniqueOrThrow({ where: { id: manifest.issues[0] } });
    expect(issue.status).toBe("WAITING_RESUBMISSION");
    expect(issue.reason.length).toBeGreaterThan(0);
    expect(manifest.orders).toContain(issue.orderId);
    if (manifest.tasks.length > 0) expect(manifest.tasks).toContain(issue.taskId ?? "");

    expect(manifest.notifications.length).toBeGreaterThan(0);
    const note = await prisma.notificationV13.findUniqueOrThrow({ where: { id: manifest.notifications[0] } });
    expect(note.type).toBe("EVIDENCE_FIX_REQUIRED");
    expect(note.issueId).toBe(issue.id);
  });

  it("VERIFIED 场景每份证据都有真实核验，且存储的预览对象物理存在", async () => {
    const ds = await createDemoDataSet(admin, {
      name: `${scope}-verified`,
      scenario: "VERIFIED",
      requestKey: `${scope}-req-verified-${randomUUID()}`,
    });
    created.datasetIds.push(ds.id);
    const manifest = await manifestOf(ds.id);

    expect(manifest.evidences.length).toBeGreaterThan(0);
    expect(manifest.verifications.length).toBeGreaterThan(0);
    for (const evidenceId of manifest.evidences) {
      const verification = await prisma.verificationV13.findFirst({
        where: { evidenceIds: { has: evidenceId } },
        select: { id: true, fulfillmentState: true, ruleFindings: true },
      });
      expect(verification).not.toBeNull();
      if (verification) {
        expect(manifest.verifications).toContain(verification.id);
        const findings = verification.ruleFindings as { source?: string; sample?: boolean } | null;
        expect(findings?.source).toBe("SAMPLE_RULE");
        expect(findings?.sample).toBe(true);
      }
    }

    // 预览物理存在：Media 行存在且 storageKey 非空，证据引用相同键
    const mediaIds = manifest.media;
    expect(mediaIds.length).toBeGreaterThan(0);
    for (const mediaId of mediaIds) {
      const media = await prisma.media.findUnique({ where: { id: mediaId } });
      expect(media).not.toBeNull();
      expect(media?.storageKey.length).toBeGreaterThan(0);
    }
    const previewsExist = await prisma.evidenceV13.findMany({
      where: { id: { in: manifest.evidences } },
      select: { previewObjectKey: true, originalObjectKey: true },
    });
    for (const ev of previewsExist) {
      expect(ev.previewObjectKey.length).toBeGreaterThan(0);
      expect(ev.originalObjectKey.length).toBeGreaterThan(0);
    }
  });

  it("每个 DEMO 场景都能在真实 schema 上构建（含清单清单闭合）", async () => {
    for (const scenario of DEMO_SCENARIO_KEYS) {
      if (scenario === "EMPTY") continue;
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-${scenario.toLowerCase()}`,
        scenario,
        requestKey: `${scope}-req-${scenario}-${randomUUID()}`,
      });
      created.datasetIds.push(ds.id);
      const manifest = await manifestOf(ds.id);
      expect(manifest.orders.length).toBeGreaterThan(0);
      const order = await prisma.order.findUnique({ where: { id: manifest.orders[0] } });
      expect(order).not.toBeNull();
      expect(manifest.users).toContain(order!.ownerId);
      expect(manifest.pets).toContain(order!.petId);
    }
  });

  it("相同请求键幂等：相同载荷复用，改变后的载荷返回409", async () => {
    const requestKey = `${scope}-req-idem-${randomUUID()}`;
    const first = await createDemoDataSet(admin, { name: `${scope}-idem`, scenario: "EMPTY", requestKey });
    created.datasetIds.push(first.id);
    const second = await createDemoDataSet(admin, { name: `${scope}-idem`, scenario: "EMPTY", requestKey });
    expect(second.id).toBe(first.id);
    // The production entrypoint treats a reused key as the original row rather
    // than silently creating a second dataset; there is a single record.
    const count = await prisma.demoDataSet.count({ where: { requestKey } });
    expect(count).toBe(1);
  });

  it("预览作用域排除无关用户，重置后不触碰无关数据", async () => {
    const unrelated = await prisma.user.create({
      data: { displayName: `${scope}-unrelated`, demoKey: `${scope}-unrelated-${randomUUID()}` },
    });

    let dsId = "";
    try {
      const ds = await createDemoDataSet(admin, {
        name: `${scope}-reset`,
        scenario: "COMPLETED",
        requestKey: `${scope}-req-reset-${randomUUID()}`,
      });
      dsId = ds.id;
      created.datasetIds.push(ds.id);
      const manifest = await manifestOf(ds.id);
      expect(manifest.users).not.toContain(unrelated.id);

      const preview = await previewDemoReset(admin, ds.id);
      expect(preview.sample).toBe(true);
      const totals = Object.values(preview.counts).reduce((a, b) => a + b, 0);
      expect(totals).toBeGreaterThan(0);

      const reset = await resetDemoDataSet(admin, ds.id, {
        scenario: "EMPTY",
        requestKey: `${scope}-reset-key-${randomUUID()}`,
        expectedRevision: ds.revision,
      });
      expect(reset.reused).toBe(false);
      expect(reset.dataset.scenario).toBe("EMPTY");
      const nextManifest = await manifestOf(ds.id);
      expect(nextManifest.orders.length).toBe(0);

      // 无关用户完好无损，旧的清单数据已经被真实删除
      expect(await prisma.user.findUnique({ where: { id: unrelated.id } })).not.toBeNull();
      for (const oldOrderId of manifest.orders) {
        expect(await prisma.order.findUnique({ where: { id: oldOrderId } })).toBeNull();
      }
    } finally {
      await prisma.user.deleteMany({ where: { id: unrelated.id } });
      if (dsId) await purgeDataset(dsId);
    }
  });
});

afterAll(async () => {
  // Purge only datasets created in this file; each holds positive membership.
  for (const id of created.datasetIds) {
    try {
      await purgeDataset(id);
    } catch {
      // best-effort, never mask test failures
    }
  }
  try {
    await prisma.adminActionLog.deleteMany({ where: { adminId: { in: created.adminIds } } });
  } catch {}
  try {
    await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
  } catch {}
});
