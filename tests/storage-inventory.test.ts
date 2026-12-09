import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile, utimes, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  collectStorageReferences,
  normalizeStorageKeyCandidate,
  scanStorageFiles,
} from "@/server/admin/storage-inventory";

/**
 * Real filesystem + real database integration tests for the private storage
 * inventory. Fixtures live under an OS temp dir and a DB row tagged with a
 * unique scope; both are cleaned up afterwards. No mocks.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const roots: string[] = [];
const createdAdminIds: string[] = [];
const createdJobIds: string[] = [];

async function makeTempRoot(prefix = "storage-inventory"): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `${prefix}-`));
  roots.push(dir);
  return dir;
}

async function writeFileAged(root: string, rel: string, bytes: Buffer, ageMs: number): Promise<string> {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, bytes, { flag: "wx" });
  const when = new Date(Date.now() - ageMs);
  await utimes(abs, when, when);
  return abs;
}

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

let backupStorageKey = "";
let backupAdminId = "";

beforeAll(async () => {
  const scope = `storage-inventory-${randomUUID()}`;
  const admin = await prisma.adminAccount.create({
    data: {
      username: `${scope}-admin`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-admin`,
      role: "SUPER",
      status: "ACTIVE",
    },
  });
  backupAdminId = admin.id;
  createdAdminIds.push(admin.id);

  // A private maintenance backup record stored only in JSON, referencing a real
  // storage-relative key. This proves the collector walks JSON columns and not
  // just dedicated key columns.
  backupStorageKey = `pocket/backups/${randomUUID()}/original.bin`;
  const job = await prisma.dataMaintenanceJob.create({
    data: {
      kind: `DELETE_PREVIEW:test`,
      status: "EXECUTED",
      createdByAdminId: admin.id,
      requestKey: `${scope}-job`,
      input: { id: `${scope}-record` },
      preview: { fingerprint: "f".repeat(64) },
      backup: {
        rows: [
          { model: "Media", data: { storageKey: backupStorageKey } },
          { model: "EvidenceV13", data: { originalObjectKey: `${backupStorageKey}.copy` } },
        ],
        metadata: { previewStorageKey: `pocket/backups/${randomUUID()}/preview.webp` },
      },
      result: { deleted: true },
    },
  });
  createdJobIds.push(job.id);
});

async function makeDataMaintenanceJobCleanup(id: string): Promise<void> {
  await prisma.dataMaintenanceJob.deleteMany({ where: { id } });
}
void makeDataMaintenanceJobCleanup;

afterEach(async () => {
  // per-test roots are removed in afterAll; leave them in place for assertions.
});

afterAll(async () => {
  try {
    if (createdJobIds.length > 0) {
      await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: createdJobIds } } });
    }
    if (createdAdminIds.length > 0) {
      await prisma.adminAccount.deleteMany({ where: { id: { in: createdAdminIds } } });
    }
  } catch {
    // best-effort cleanup must not mask assertion failures
  }
  for (const dir of roots) {
    try {
      const stat = await lstat(dir);
      if (stat.isDirectory()) await rm(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("normalizeStorageKeyCandidate", () => {
  it("accepts relative slash keys and rejects traversal or absolute paths", () => {
    expect(normalizeStorageKeyCandidate("pocket/2024/01/a.webp")).toBe("pocket/2024/01/a.webp");
    expect(normalizeStorageKeyCandidate("pocket\\2024\\01\\a.webp")).toBe("pocket/2024/01/a.webp");
    expect(normalizeStorageKeyCandidate("../etc/passwd")).toBeNull();
    expect(normalizeStorageKeyCandidate("pocket/../../etc/passwd")).toBeNull();
    expect(normalizeStorageKeyCandidate("/abs/path")).toBeNull();
    expect(normalizeStorageKeyCandidate("C:/Windows/system32")).toBeNull();
    expect(normalizeStorageKeyCandidate("http://example.com/a")).toBeNull();
    expect(normalizeStorageKeyCandidate("")).toBeNull();
  });
});

describe("collectStorageReferences", () => {
  it("finds dedicated storage columns plus JSON-embedded private backup keys", async () => {
    const references = await collectStorageReferences(prisma);
    const primary = normalizeStorageKeyCandidate(backupStorageKey);
    const copy = normalizeStorageKeyCandidate(`${backupStorageKey}.copy`);
    expect(primary).not.toBeNull();
    expect(copy).not.toBeNull();
    expect(references.has(primary as string)).toBe(true);
    expect(references.has(copy as string)).toBe(true);
  });
});

describe("scanStorageFiles", () => {
  it("keeps referenced/old files as candidates and protects referenced or recent ones", async () => {
    const root = await makeTempRoot();
    const referencedBytes = Buffer.from("referenced-old-bytes");
    const orphanOld = Buffer.from("orphan-old-bytes");
    const orphanRecent = Buffer.from("orphan-recent-bytes");

    await writeFileAged(root, "keep/referenced.bin", referencedBytes, 2 * DAY);
    await writeFileAged(root, "orphan/old.bin", orphanOld, 2 * DAY);
    await writeFileAged(root, "orphan/recent.bin", orphanRecent, 60 * 1000);

    const references = new Set(["keep/referenced.bin"]);
    const result = await scanStorageFiles(root, references, { minAgeMs: DAY, maxFiles: 100 });

    expect(result.complete).toBe(true);
    expect(result.kept.referenced).toBe(1);
    expect(result.kept.recent).toBe(1);
    expect(result.candidates.length).toBe(1);
    const candidate = result.candidates[0];
    expect(candidate.key).toBe("orphan/old.bin");
    expect(candidate.sha256).toBe(sha256Of(orphanOld));
    expect(candidate.sizeBytes).toBe(orphanOld.byteLength);
    expect(result.scanned).toBe(3);
  });

  it("ignores .maintenance-quarantine trees and refuses symlink traversal outside the root", async () => {
    const root = await makeTempRoot();
    const outside = await makeTempRoot("storage-inventory-outside");
    const outsideBytes = Buffer.from("outside-should-not-be-hashed");
    await writeFileAged(outside, "private.bin", outsideBytes, 2 * DAY);

    await writeFileAged(root, ".maintenance-quarantine/leftover.bin", Buffer.from("quarantined"), 2 * DAY);
    const linkPath = path.join(root, "escape.bin");
    try {
      await symlink(path.join(outside, "private.bin"), linkPath, "file");
    } catch {
      // Windows without privileges: skipping symlink assertion is fine.
      return;
    }

    const result = await scanStorageFiles(root, new Set(), { minAgeMs: 0, maxFiles: 100 });
    const keys = result.candidates.map((c) => c.key);
    expect(keys).not.toContain("escape.bin");
    expect(keys.some((k) => k.startsWith(".maintenance-quarantine"))).toBe(false);
    expect(result.kept.unsafe).toBeGreaterThanOrEqual(1);
  });

  it("marks complete=false when enumeration exceeds maxFiles", async () => {
    const root = await makeTempRoot();
    for (let i = 0; i < 5; i += 1) {
      await writeFileAged(root, `bulk/${i}.bin`, Buffer.from(`bulk-${i}`), 2 * DAY);
    }
    const result = await scanStorageFiles(root, new Set(), { minAgeMs: DAY, maxFiles: 2 });
    expect(result.complete).toBe(false);
    expect(result.scanned).toBeLessThanOrEqual(2);
  });

  it("rejects a symlinked storage root", async () => {
    const realRoot = await makeTempRoot();
    const parent = await makeTempRoot("storage-inventory-linkparent");
    const linkRoot = path.join(parent, "root-link");
    try {
      await symlink(realRoot, linkRoot, "dir");
    } catch {
      return;
    }
    await expect(scanStorageFiles(linkRoot, new Set(), { minAgeMs: 0 })).rejects.toThrow();
  });

  it("surfaces I/O errors instead of treating them as empty", async () => {
    const missing = path.join(tmpdir(), `does-not-exist-${randomUUID()}`);
    await expect(scanStorageFiles(missing, new Set(), { minAgeMs: 0 })).rejects.toThrow();
  });
});
