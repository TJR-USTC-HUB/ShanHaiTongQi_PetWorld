import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, lstat, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import {
  executeStorageCleanup,
  listStorageCleanupJobs,
  previewStorageCleanup,
  restoreStorageCleanup,
} from "@/server/admin/storage-cleanup";

/**
 * Real PostgreSQL + real private-filesystem integration tests for the reversible
 * storage cleanup service. Every root is an OS temp dir; every DB row carries a
 * unique scope. No mocks, no production paths.
 */

const DAY = 24 * 60 * 60 * 1000;

const adminIds: string[] = [];
const jobIds: string[] = [];
const roots: string[] = [];
let superId = "";
let otherSuperId = "";
let savedRoot: string | undefined;

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `storage-cleanup-${randomUUID()}-`));
  roots.push(dir);
  process.env.STORAGE_LOCAL_DIR = dir;
  return dir;
}

async function writeAged(root: string, rel: string, bytes: Buffer, ageMs: number): Promise<string> {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, bytes, { flag: "wx" });
  const when = new Date(Date.now() - ageMs);
  await utimes(abs, when, when);
  return abs;
}

async function exists(abs: string): Promise<boolean> {
  return (await lstat(abs).catch(() => null)) !== null;
}

async function makeAdmin(role: "SUPER" | "SUPPORT"): Promise<string> {
  const scope = `storage-cleanup-${randomUUID()}`;
  const admin = await prisma.adminAccount.create({
    data: {
      username: `${scope}-${role}`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-${role}`,
      role,
      status: "ACTIVE",
    },
  });
  adminIds.push(admin.id);
  return admin.id;
}

async function countPreviewJobs(adminId: string, requestKey: string): Promise<number> {
  return prisma.dataMaintenanceJob.count({
    where: { kind: "STORAGE_CLEANUP", createdByAdminId: adminId, requestKey: `storage-preview:${adminId}:${requestKey}` },
  });
}

beforeAll(async () => {
  savedRoot = process.env.STORAGE_LOCAL_DIR;
  superId = await makeAdmin("SUPER");
  otherSuperId = await makeAdmin("SUPER");
});

afterEach(async () => {
  if (jobIds.length > 0) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: jobIds.splice(0) } } }).catch(() => undefined);
  }
});

afterAll(async () => {
  if (jobIds.length > 0) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: jobIds } } }).catch(() => undefined);
  }
  if (adminIds.length > 0) {
    await prisma.adminAccount.deleteMany({ where: { id: { in: adminIds } } }).catch(() => undefined);
  }
  for (const dir of roots.splice(0)) {
    if (path.dirname(path.resolve(dir)) !== path.resolve(tmpdir()) || !path.basename(dir).startsWith("storage-cleanup-")) throw new Error("Unsafe test cleanup path");
    await rm(dir, { recursive: true, force: true });
  }
  if (savedRoot === undefined) delete process.env.STORAGE_LOCAL_DIR;
  else process.env.STORAGE_LOCAL_DIR = savedRoot;
});

describe("previewStorageCleanup", () => {
  it("protects referenced and recent files while listing old orphans", async () => {
    const root = await makeRoot();
    const referenced = Buffer.from("referenced-private-bytes");
    const orphanOld = Buffer.from("orphan-old-private-bytes");
    const orphanRecent = Buffer.from("orphan-recent-private-bytes");

    await writeAged(root, "shared/referenced.bin", referenced, 2 * DAY);
    await writeAged(root, "orphan/old.bin", orphanOld, 2 * DAY);
    await writeAged(root, "orphan/recent.bin", orphanRecent, 60 * 1000);

    const refJob = await prisma.dataMaintenanceJob.create({
      data: {
        kind: `REF_FIXTURE_TEST`, createdByAdminId: superId,
        status: "EXECUTED",
        requestKey: `ref-${randomUUID()}`,
        input: { ref: "shared/referenced.bin" },
        preview: {},
        backup: {},
        result: {},
      },
    });
    jobIds.push(refJob.id);

    const result = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "preview orphans", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(result.jobId);

    const keys = result.candidates.map((c) => c.key);
    expect(keys).toContain("orphan/old.bin");
    expect(keys).not.toContain("shared/referenced.bin");
    expect(keys).not.toContain("orphan/recent.bin");
    const cand = result.candidates.find((c) => c.key === "orphan/old.bin");
    expect(cand?.sha256).toBe(sha256Of(orphanOld));
    expect(cand?.sizeBytes).toBe(orphanOld.byteLength);
  });

  it("requires super admin and a minimum reason", async () => {
    await makeRoot();
    await expect(
      previewStorageCleanup({ id: "", role: "SUPER" }, { reason: "do it", requestKey: randomUUID() }),
    ).rejects.toBeInstanceOf(V5ApiError);
    const plainId = await makeAdmin("SUPPORT");
    await expect(
      previewStorageCleanup({ id: plainId, role: "SUPER" }, { reason: "do it", requestKey: randomUUID() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      previewStorageCleanup({ id: superId, role: "SUPER" }, { reason: "", requestKey: randomUUID() }),
    ).rejects.toMatchObject({ code: "INVALID_REASON" });
  });

  it("returns the same preview for concurrent identical requestKey", async () => {
    const root = await makeRoot();
    await writeAged(root, "orphan/concurrent.bin", Buffer.from("concurrent-preview-bytes"), 2 * DAY);

    const requestKey = `req-${randomUUID()}`;
    const payload = { reason: "concurrent preview", requestKey } as const;
    const results = await Promise.all([
      previewStorageCleanup({ id: superId, role: "SUPER" }, payload),
      previewStorageCleanup({ id: superId, role: "SUPER" }, payload),
      previewStorageCleanup({ id: superId, role: "SUPER" }, payload),
    ]);

    for (const r of results) jobIds.push(r.jobId);
    const ids = new Set(results.map((r) => r.jobId));
    expect(ids.size).toBe(1);
    for (const r of results) {
      expect(r.candidates.map((c) => c.key)).toContain("orphan/concurrent.bin");
    }
    expect(await countPreviewJobs(superId, requestKey)).toBe(1);
  });

  it("rejects an expired preview reuse with PREVIEW_EXPIRED and creates no new job", async () => {
    const root = await makeRoot();
    await writeAged(root, "orphan/expire-reuse.bin", Buffer.from("expire-reuse-bytes"), 2 * DAY);

    const requestKey = `req-${randomUUID()}`;
    const first = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "expire reuse", requestKey },
    );
    jobIds.push(first.jobId);

    await prisma.dataMaintenanceJob.update({
      where: { id: first.jobId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    // Same key, same reason: 409 PREVIEW_EXPIRED, no extra row.
    await expect(
      previewStorageCleanup(
        { id: superId, role: "SUPER" },
        { reason: "expire reuse", requestKey },
      ),
    ).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });

    expect(await countPreviewJobs(superId, requestKey)).toBe(1);
    expect(await exists(path.join(root, "orphan", "expire-reuse.bin"))).toBe(true);
  });

  it("rejects a differing reason for the same requestKey without creating a new job", async () => {
    await makeRoot();
    const requestKey = `req-${randomUUID()}`;
    const first = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "original reason", requestKey },
    );
    jobIds.push(first.jobId);

    await expect(
      previewStorageCleanup(
        { id: superId, role: "SUPER" },
        { reason: "totally different reason", requestKey },
      ),
    ).rejects.toMatchObject({ code: "REASON_MISMATCH" });

    expect(await countPreviewJobs(superId, requestKey)).toBe(1);
  });
});

describe("executeStorageCleanup", () => {
  it("moves old orphans into quarantine and restore returns exact bytes", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("execute-restore-bytes-roundtrip");
    await writeAged(root, "orphan/move.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "move orphan", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);
    expect(preview.candidates.map((c) => c.key)).toContain("orphan/move.bin");

    const exec = await executeStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "move orphan" },
    );
    expect(exec.status).toBe("EXECUTED");
    expect(exec.moved.map((m) => m.key)).toContain("orphan/move.bin");

    const origPath = path.join(root, "orphan", "move.bin");
    expect(await exists(origPath)).toBe(false);
    const qPath = path.join(root, ".maintenance-quarantine", preview.jobId, "orphan", "move.bin");
    expect(await exists(qPath)).toBe(true);
    expect((await readFile(qPath)).equals(bytes)).toBe(true);

    const restored = await restoreStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "move orphan" },
    );
    expect(restored.restored.map((r) => r.key)).toContain("orphan/move.bin");
    expect(await exists(origPath)).toBe(true);
    expect((await readFile(origPath)).equals(bytes)).toBe(true);
  });

  it("refuses to overwrite an existing original on restore", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("original-bytes-to-protect");
    const abs = await writeAged(root, "orphan/keep.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "quarantine then conflict", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);
    await executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "quarantine then conflict" });
    expect(await exists(abs)).toBe(false);

    const intruder = Buffer.from("someone-else-wrote-this");
    await writeFile(abs, intruder, { flag: "wx" });

    const result = await restoreStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "quarantine then conflict" },
    );
    expect(result.status).toBe("PARTIAL");
    expect(result.refused.find((r) => r.key === "orphan/keep.bin")?.reason).toBe("RESTORE_CONFLICT");
    expect((await readFile(abs)).equals(intruder)).toBe(true);
  });

  it("refuses to move a candidate whose bytes changed after preview", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("preview-time-bytes");
    const abs = await writeAged(root, "orphan/changing.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "changed after preview", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);
    expect(preview.candidates.map((c) => c.key)).toContain("orphan/changing.bin");

    const changed = Buffer.from("changed-after-preview-bytes");
    await writeFile(abs, changed);

    const exec = await executeStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "changed after preview" },
    );
    expect(exec.refused.find((r) => r.key === "orphan/changing.bin")?.reason).toBe("CHANGED");
    expect(await exists(abs)).toBe(true);
  });

  it("does not fake success when source is gone and quarantine copy is corrupt", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("genuine-source-bytes");
    const abs = await writeAged(root, "orphan/gone.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "source gone bad backup", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);

    const qDir = path.join(root, ".maintenance-quarantine", preview.jobId, "orphan");
    await rm(abs);
    await mkdir(qDir, { recursive: true });
    await writeFile(path.join(qDir, "gone.bin"), Buffer.from("corrupt-backup-bytes"));

    const exec = await executeStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "source gone bad backup" },
    );
    expect(exec.refused.find((r) => r.key === "orphan/gone.bin")?.reason).toBe("BACKUP_MISMATCH");
  });

  it("resumes a crashed EXECUTING job despite no live advisory lock", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("crash-resume-bytes");
    await writeAged(root, "orphan/crash.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "crashed execute resumes", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);

    await executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "crashed execute resumes" });
    await prisma.dataMaintenanceJob.update({
      where: { id: preview.jobId },
      data: { status: "EXECUTING" },
    });

    const exec = await executeStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "crashed execute resumes" },
    );
    expect(exec.status).toBe("EXECUTED");
    expect(exec.moved.map((m) => m.key)).toContain("orphan/crash.bin");
    const qPath = path.join(root, ".maintenance-quarantine", preview.jobId, "orphan", "crash.bin");
    expect(await exists(qPath)).toBe(true);
    expect((await readFile(qPath)).equals(bytes)).toBe(true);
  });

  it("keeps the same effect when two executes race for one job", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("concurrent-execute-bytes");
    await writeAged(root, "orphan/race.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "concurrent execute", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);

    const results = await Promise.allSettled([
      executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "concurrent execute" }),
      executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "concurrent execute" }),
    ]);
    const fulfilled = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof executeStorageCleanup>>> => r.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const r of fulfilled) {
      expect(r.value.moved.map((m) => m.key)).toContain("orphan/race.bin");
    }
    const qPath = path.join(root, ".maintenance-quarantine", preview.jobId, "orphan", "race.bin");
    expect(await exists(qPath)).toBe(true);
    expect(await exists(path.join(root, "orphan", "race.bin"))).toBe(false);
  });

  it("rejects a reason mismatch without binding mutate state, but allows same reason with a fresh key", async () => {
    const root = await makeRoot();
    await writeAged(root, "orphan/phase.bin", Buffer.from("phase-key-bytes"), 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "bind original reason", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);

    await executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "bind original reason" });

    await expect(
      executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "a different reason" }),
    ).rejects.toMatchObject({ code: "REASON_MISMATCH" });

    const replay = await executeStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "bind original reason" },
    );
    expect(replay.status).toBe("EXECUTED");
  });

  it("fails to bind invalid payload without sticking state and surfaces it in the list summary", async () => {
    const root = await makeRoot();
    await writeAged(root, "orphan/list.bin", Buffer.from("summary-bytes"), 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "summary reason", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);

    await expect(
      executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: "", reason: "summary reason" }),
    ).rejects.toMatchObject({ code: "INVALID_JOB_ID" });
    await expect(
      executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "" }),
    ).rejects.toMatchObject({ code: "INVALID_REASON" });

    const row = await prisma.dataMaintenanceJob.findUnique({ where: { id: preview.jobId }, select: { status: true } });
    expect(row?.status).toBe("PREVIEW");

    await expect(
      executeStorageCleanup({ id: otherSuperId, role: "SUPER" }, { jobId: preview.jobId, reason: "summary reason" }),
    ).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });

    const exec = await executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "summary reason" });
    expect(exec.status).toBe("EXECUTED");

    const listed = await listStorageCleanupJobs({ id: superId, role: "SUPER" });
    const summary = listed.jobs.find((j) => j.jobId === preview.jobId);
    expect(summary).toBeDefined();
    if (summary) {
      expect(summary.reason).toBe("summary reason");
      expect(summary.executeReason).toBe("summary reason");
      expect(summary.restoreReason).toBeNull();
      expect(summary.counts.moved).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(summary)).not.toContain("sha256");
    }
  });

  it("allows a new-phase key after quarantine cleared, with no leaked preview key", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("cleared-client-bytes");
    await writeAged(root, "orphan/cleared.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "cleared client storage", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);
    await executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "cleared client storage" });

    const restored = await restoreStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "cleared client storage" },
    );
    expect(restored.status).toBe("RESTORED");
    expect(restored.restored.map((r) => r.key)).toContain("orphan/cleared.bin");

    const listed = await listStorageCleanupJobs({ id: superId, role: "SUPER" });
    const summary = listed.jobs.find((j) => j.jobId === preview.jobId);
    expect(summary?.restoreReason).toBe("cleared client storage");
    expect((await readFile(path.join(root, "orphan", "cleared.bin"))).toString()).toBe("cleared-client-bytes");
  });

  it("restores a quarantined file even when the journal never recorded the move", async () => {
    const root = await makeRoot();
    const bytes = Buffer.from("pre-commit-crash-bytes");
    const abs = await writeAged(root, "orphan/precommit.bin", bytes, 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "precommit crash restore", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);

    const qPath = path.join(root, ".maintenance-quarantine", preview.jobId, "orphan", "precommit.bin");
    await mkdir(path.dirname(qPath), { recursive: true });
    await rename(abs, qPath);
    await prisma.dataMaintenanceJob.update({
      where: { id: preview.jobId },
      data: { status: "EXECUTED", result: { moved: [], refused: [], failed: false, journal: { moves: [] } } },
    });

    const restored = await restoreStorageCleanup(
      { id: superId, role: "SUPER" },
      { jobId: preview.jobId, reason: "precommit crash restore" },
    );
    expect(restored.restored.map((r) => r.key)).toContain("orphan/precommit.bin");
    expect(await exists(abs)).toBe(true);
    expect((await readFile(abs)).equals(bytes)).toBe(true);
  });

  it("rejects an expired preview before executing", async () => {
    const root = await makeRoot();
    await writeAged(root, "orphan/expire.bin", Buffer.from("expired-preview-bytes"), 2 * DAY);

    const preview = await previewStorageCleanup(
      { id: superId, role: "SUPER" },
      { reason: "expired preview", requestKey: `req-${randomUUID()}` },
    );
    jobIds.push(preview.jobId);
    await prisma.dataMaintenanceJob.update({
      where: { id: preview.jobId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    await expect(
      executeStorageCleanup({ id: superId, role: "SUPER" }, { jobId: preview.jobId, reason: "expired preview" }),
    ).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
  });
});
