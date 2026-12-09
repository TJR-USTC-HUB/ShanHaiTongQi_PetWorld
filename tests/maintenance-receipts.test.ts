import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { listMaintenanceReceipts, type MaintenanceActor } from "@/server/admin/maintenance-receipts";

/**
 * Real database integration tests for maintenance receipt discovery.
 * No mocks and no filesystem writes: every fixture is a DataMaintenanceJob /
 * DemoDataSet / AdminAccount row tagged with a unique scope and cleaned up
 * afterwards. Rows owned by other ids are never touched.
 */

const scope = `maintenance-receipts-${randomUUID()}`;
const created = {
  adminIds: [] as string[],
  jobIds: [] as string[],
  datasetIds: [] as string[],
};

let superId = "";
let altSuperId = "";
let plainId = "";
let superActor: MaintenanceActor;
let plainActor: MaintenanceActor;

async function makeAdmin(role: "SUPER" | "SUPPORT"): Promise<string> {
  const admin = await prisma.adminAccount.create({
    data: {
      username: `${scope}-${role}-${randomUUID()}`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-${role}`,
      role,
      status: "ACTIVE",
    },
  });
  created.adminIds.push(admin.id);
  return admin.id;
}

async function makeDeleteReceipt(opts: {
  adminId: string;
  resourceKey: string;
  recordId: string;
  status: "EXECUTED" | "PREVIEW" | "RESTORED";
}) {
  const job = await prisma.dataMaintenanceJob.create({
    data: {
      kind: `DELETE_PREVIEW:${opts.resourceKey}`,
      status: opts.status,
      createdByAdminId: opts.adminId,
      requestKey: `${scope}-del-${randomUUID()}`,
      input: { id: opts.recordId, reason: "receipt fixture" },
      preview: { fingerprint: "f".repeat(64), affected: [], restricted: false },
      backup: { id: opts.recordId, secretArea: "never-exposed" },
      result: { deleted: opts.status === "EXECUTED", jobId: "self" },
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  created.jobIds.push(job.id);
  return job.id;
}

async function makeDataset(opts: { adminId: string; revision: number }) {
  const ds = await prisma.demoDataSet.create({
    data: {
      name: `${scope}-dataset`,
      scenario: "EMPTY",
      ownerId: "pending",
      providerUserId: "pending",
      status: "ACTIVE",
      manifest: { sample: true },
      revision: opts.revision,
      initializedAt: new Date(),
      createdByAdminId: opts.adminId,
      requestKey: `${scope}-ds-${randomUUID()}`,
    },
  });
  created.datasetIds.push(ds.id);
  return ds.id;
}

async function makeResetReceipt(opts: {
  adminId: string;
  datasetId: string;
  revision: number;
  status: "COMPLETED" | "EXECUTING" | "FAILED";
  expiresInMs?: number;
}) {
  const ttl = opts.expiresInMs ?? 60 * 60 * 1000;
  const job = await prisma.dataMaintenanceJob.create({
    data: {
      kind: "DEMO_DATASET_RESET",
      status: opts.status,
      createdByAdminId: opts.adminId,
      requestKey: `${scope}-reset-${randomUUID()}`,
      input: {
        datasetId: opts.datasetId,
        scenario: "EMPTY",
        expectedRevision: 0,
        digest: "payload-hash",
      },
      preview: { counts: { users: 1 }, secretMarker: "never-exposed" },
      backup: { rows: [{ model: "User", data: { phoneCiphertext: "never-exposed" } }] },
      result: { datasetId: opts.datasetId, scenario: "EMPTY", revision: opts.revision },
      expiresAt: new Date(Date.now() + ttl),
    },
  });
  created.jobIds.push(job.id);
  return job.id;
}

async function makeRestoreReceipt(opts: { adminId: string; datasetId: string; consumedJobId: string }) {
  const job = await prisma.dataMaintenanceJob.create({
    data: {
      kind: "DEMO_DATASET_RESTORE",
      status: "COMPLETED",
      createdByAdminId: opts.adminId,
      requestKey: `${scope}-restore-${randomUUID()}`,
      input: { datasetId: opts.datasetId, jobId: opts.consumedJobId, expectedRevision: 1 },
      preview: {},
      backup: { rows: [] },
      result: { datasetId: opts.datasetId, revision: 1, restoredJobId: opts.consumedJobId },
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  created.jobIds.push(job.id);
  return job.id;
}

beforeAll(async () => {
  superId = await makeAdmin("SUPER");
  altSuperId = await makeAdmin("SUPER");
  plainId = await makeAdmin("SUPPORT");
  superActor = { id: superId, role: "SUPER" };
  plainActor = { id: plainId, role: "SUPER" }; // forged claim: DB says ADMIN
});

describe("maintenance receipt discovery", () => {
  it("returns EXECUTED delete receipts for the caller only", async () => {
    const recordId = `${scope}-rec-mine`;
    const mine = await makeDeleteReceipt({ adminId: superId, resourceKey: "users", recordId, status: "EXECUTED" });
    await makeDeleteReceipt({ adminId: altSuperId, resourceKey: "users", recordId: `${scope}-rec-other`, status: "EXECUTED" });
    const previewOnly = await makeDeleteReceipt({ adminId: superId, resourceKey: "users", recordId: `${scope}-rec-preview`, status: "PREVIEW" });

    const result = await listMaintenanceReceipts(superActor, { resource: "users" });
    const matching = result.receipts.filter((r) => r.kind === "DELETE" && r.recordId === recordId);
    expect(matching.length).toBe(1);
    const receipt = matching[0];
    if (receipt && receipt.kind === "DELETE") {
      expect(receipt.jobId).toBe(mine);
      expect(receipt.resource).toBe("users");
      expect(receipt.revision).toBeNull();
    }
    expect(result.receipts.some((r) => r.kind === "DELETE" && r.jobId === previewOnly)).toBe(false);
    expect(result.receipts.some((r) => r.kind === "DELETE" && r.recordId === `${scope}-rec-other`)).toBe(false);
  });

  it("never exposes raw backup/input/preview/result on the returned shape", async () => {
    const recordId = `${scope}-rec-shape`;
    await makeDeleteReceipt({ adminId: superId, resourceKey: "pets", recordId, status: "EXECUTED" });
    const result = await listMaintenanceReceipts(superActor, { resource: "pets", limit: 100 });
    const entry = result.receipts.find((r) => r.kind === "DELETE" && r.recordId === recordId);
    expect(entry).toBeDefined();
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("never-exposed");
    expect(serialized).not.toContain("secretArea");
    if (entry) {
      expect(Object.keys(entry).sort()).toEqual(["createdAt", "jobId", "kind", "recordId", "resource", "revision"].sort());
    }
  });

  it("rejects a non-SUPER admin even when role claim is forged", async () => {
    await expect(listMaintenanceReceipts(plainActor, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listMaintenanceReceipts({ id: "", role: "SUPER" }, {})).rejects.toBeInstanceOf(V5ApiError);
  });

  it("surfaces current dataset reset receipt while hiding stale, consumed, expired jobs", async () => {
    const currentDs = await makeDataset({ adminId: superId, revision: 3 });
    const currentJob = await makeResetReceipt({ adminId: superId, datasetId: currentDs, revision: 3, status: "COMPLETED" });

    // Revision advanced past the job result.
    const advancedDs = await makeDataset({ adminId: superId, revision: 5 });
    await makeResetReceipt({ adminId: superId, datasetId: advancedDs, revision: 4, status: "COMPLETED" });

    // Already consumed by a COMPLETED restore.
    const consumedDs = await makeDataset({ adminId: superId, revision: 2 });
    const consumedJob = await makeResetReceipt({ adminId: superId, datasetId: consumedDs, revision: 2, status: "COMPLETED" });
    await makeRestoreReceipt({ adminId: superId, datasetId: consumedDs, consumedJobId: consumedJob });

    // Expired.
    const expiredDs = await makeDataset({ adminId: superId, revision: 1 });
    await makeResetReceipt({ adminId: superId, datasetId: expiredDs, revision: 1, status: "COMPLETED", expiresInMs: -60_000 });

    // Non-COMPLETED.
    const pendingDs = await makeDataset({ adminId: superId, revision: 6 });
    await makeResetReceipt({ adminId: superId, datasetId: pendingDs, revision: 6, status: "EXECUTING" });

    const result = await listMaintenanceReceipts(superActor, { limit: 100 });
    const byDataset = new Map<string, number>();
    for (const r of result.receipts) if (r.kind === "DEMO_RESET") byDataset.set(r.datasetId, r.revision);

    expect(byDataset.get(currentDs)).toBe(3);
    expect(byDataset.has(advancedDs)).toBe(false);
    expect(byDataset.has(consumedDs)).toBe(false);
    expect(byDataset.has(expiredDs)).toBe(false);
    expect(byDataset.has(pendingDs)).toBe(false);

    const current = result.receipts.find(
      (r) => r.kind === "DEMO_RESET" && r.jobId === currentJob,
    );
    expect(current).toBeDefined();
    if (current && current.kind === "DEMO_RESET") {
      expect(current.revision).toBe(3);
      expect(Object.keys(current).sort()).toEqual(["createdAt", "datasetId", "jobId", "kind", "revision"].sort());
      expect(JSON.stringify(current)).not.toContain("never-exposed");
    }
  });

  it("restricts reset receipts to the caller's datasets", async () => {
    const otherDs = await makeDataset({ adminId: altSuperId, revision: 1 });
    await makeResetReceipt({ adminId: altSuperId, datasetId: otherDs, revision: 1, status: "COMPLETED" });
    const result = await listMaintenanceReceipts(superActor, { limit: 100 });
    expect(result.receipts.some((r) => r.kind === "DEMO_RESET" && r.datasetId === otherDs)).toBe(false);
  });

  it("filters by resource and by datasetId independently", async () => {
    const usersRec = `${scope}-filter-users`;
    const petsRec = `${scope}-filter-pets`;
    await makeDeleteReceipt({ adminId: superId, resourceKey: "users", recordId: usersRec, status: "EXECUTED" });
    await makeDeleteReceipt({ adminId: superId, resourceKey: "pets", recordId: petsRec, status: "EXECUTED" });

    const onlyUsers = await listMaintenanceReceipts(superActor, { resource: "users", limit: 100 });
    expect(onlyUsers.receipts.every((r) => r.kind === "DELETE")).toBe(true);
    expect(onlyUsers.receipts.some((r) => r.kind === "DELETE" && r.recordId === usersRec)).toBe(true);
    expect(onlyUsers.receipts.some((r) => r.kind === "DELETE" && r.recordId === petsRec)).toBe(false);

    const targetDs = await makeDataset({ adminId: superId, revision: 1 });
    await makeResetReceipt({ adminId: superId, datasetId: targetDs, revision: 1, status: "COMPLETED" });
    const byDataset = await listMaintenanceReceipts(superActor, { datasetId: targetDs, limit: 100 });
    expect(byDataset.receipts.every((r) => r.kind === "DEMO_RESET" && r.datasetId === targetDs)).toBe(true);
    expect(byDataset.receipts.length).toBe(1);
  });

  it("clamps limit to a bounded 1..100 range", async () => {
    for (let i = 0; i < 3; i += 1) {
      await makeDeleteReceipt({ adminId: superId, resourceKey: "zoo", recordId: `${scope}-limit-${i}`, status: "EXECUTED" });
    }
    const low = await listMaintenanceReceipts(superActor, { limit: -5 });
    expect(low.receipts.length).toBeGreaterThanOrEqual(1);
    const over = await listMaintenanceReceipts(superActor, { limit: 9999 });
    expect(over.receipts.length).toBeLessThanOrEqual(100);
  });
});

function safeDeleteAdminsSchedule() {
  return { superId, altSuperId, plainId };
}
void safeDeleteAdminsSchedule;

afterAll(async () => {
  try {
    if (created.jobIds.length > 0) {
      await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: created.jobIds } } });
    }
    if (created.datasetIds.length > 0) {
      await prisma.demoDataSet.deleteMany({ where: { id: { in: created.datasetIds } } });
    }
    if (created.adminIds.length > 0) {
      await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
    }
  } catch {
    // best-effort cleanup must not mask assertion failures
  }
});
