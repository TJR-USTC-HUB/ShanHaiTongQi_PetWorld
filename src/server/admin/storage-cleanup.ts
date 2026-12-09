import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { AdminRole, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { recordAdminAction } from "@/server/admin/audit";
import {
  MIN_SAFE_MUTATION_AGE_MS,
  collectStorageReferences,
  normalizeStorageKeyCandidate,
  scanStorageFiles,
  type StorageCandidate,
} from "@/server/admin/storage-inventory";

/**
 * Reversible orphan private-file cleanup.
 *
 * All mutation happens inside `<root>/.maintenance-quarantine/<jobId>/`, using
 * `rename` on the same filesystem so bytes are never copied and never deleted.
 * A `DataMaintenanceJob` (kind `STORAGE_CLEANUP`) records the preview, the
 * durable `journal` of in-flight moves, and the final result so retries resume
 * rather than duplicate or lie.
 */

const JOB_KIND = "STORAGE_CLEANUP";
const QUARANTINE_DIR = ".maintenance-quarantine";
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const PREVIEW_MAX_CANDIDATES = 500;
const SCAN_MAX_FILES = 5000;
const REASON_MAX = 500;
const REQUEST_KEY_MAX = 200;
const LIST_LIMIT = 30;
const IP_HINT = null;

interface Actor {
  id: string;
  role?: string;
}

interface PreviewInput {
  reason: string;
  requestKey: string;
}

/**
 * Public input for execute/restore. The preview requestKey is NOT required
 * here because a fresh browser list has no way to know it. The phase-specific
 * key and reason are stored privately against the job and enforced below.
 */
interface ExecuteInput {
  jobId: string;
  reason: string;
  requestKey?: string;
}

interface PhaseKey {
  requestKey: string;
  reason: string;
}

const PHASE_FILE_DEADLINE_MS = 2 * 60 * 1000;
const LOCK_TIMEOUT_MS = 600000;

interface BackupEntry {
  key: string;
  sha256: string;
  mtimeMs: number;
  sizeBytes: number;
}

type PreviewInputJson = {
  rootDigest: string;
  reason: string;
  requestKey: string;
  executePhase?: { requestKey: string; reason: string } | null;
  restorePhase?: { requestKey: string; reason: string } | null;
  minAgeMs: number;
  candidates: BackupEntry[];
  counts: { referenced: number; recent: number; unsafe: number };
  scanned: number;
  complete: boolean;
};

type JournalJson = {
  moves: { key: string; status: "moved" | "pending" | "restored" }[];
};

type ResultJson = {
  moved: BackupEntry[];
  refused: { key: string; reason: string }[];
  failed: boolean;
  error?: string;
  restoredCount?: number;
  restored?: { key: string }[];
};

function assertReason(reason: unknown): string {
  if (typeof reason !== "string") throw new V5ApiError("INVALID_REASON", "请填写操作原因", 400);
  const trimmed = reason.trim();
  if (trimmed.length < 2) throw new V5ApiError("INVALID_REASON", "操作原因过短", 400);
  if (trimmed.length > REASON_MAX) throw new V5ApiError("INVALID_REASON", "操作原因过长", 400);
  return trimmed;
}

function assertRequestKey(value: unknown): string {
  if (typeof value !== "string") throw new V5ApiError("INVALID_REQUEST_KEY", "请求标识无效", 400);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > REQUEST_KEY_MAX) throw new V5ApiError("INVALID_REQUEST_KEY", "请求标识无效", 400);
  return trimmed;
}

/**
 * Execute/restore must accept inputs with no pre-known requestKey. If a key is
 * present it is validated; if absent we generate a fresh one and bind it into
 * the phase record on first use. Existing phase records win on retry.
 */
function optionalRequestKey(value: unknown): string {
  if (value === undefined || value === null) return randomUUID();
  return assertRequestKey(value);
}

function parsePhaseKey(raw: unknown): PhaseKey | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.requestKey !== "string" || typeof obj.reason !== "string") return null;
  return { requestKey: obj.requestKey, reason: obj.reason };
}

async function requireSuper(actor: Actor): Promise<string> {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  const admin = await prisma.adminAccount.findUnique({
    where: { id: actor.id },
    select: { id: true, role: true, status: true },
  });
  if (!admin || admin.role !== AdminRole.SUPER || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return admin.id;
}

/** Root is exclusively env-driven. No caller may inject a path. */
function resolveRoot(): string {
  const raw = process.env.STORAGE_LOCAL_DIR;
  if (!raw || raw.trim().length === 0) throw new V5ApiError("STORAGE_ROOT_MISSING", "私有存储未配置", 500);
  return path.resolve(raw.trim());
}

function rootDigest(root: string): string {
  return createHash("sha256").update(root).digest("hex");
}

function quarantineRoot(root: string): string {
  return path.join(root, QUARANTINE_DIR);
}

function jobQuarantineDir(root: string, jobId: string): string {
  return path.join(quarantineRoot(root), jobId);
}

function quarantinePathFor(root: string, jobId: string, key: string): string {
  return path.join(jobQuarantineDir(root, jobId), ...key.split("/"));
}

function isPathInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const withSep = root.endsWith(path.sep) ? root : root + path.sep;
  return candidate.startsWith(withSep);
}

/**
 * Reject if `root` itself is a symlink, the path is not inside root, or any
 * ancestor between root and the final file is a symlink/junction. Uses lstat
 * on every segment (never `realpath` on the final file because we may need to
 * verify a not-yet-existing path).
 */
async function assertSafeAncestors(root: string, absPath: string): Promise<void> {
  if (!isPathInside(root, absPath)) throw new V5ApiError("PATH_ESCAPE", "路径越界", 500);
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new V5ApiError("STORAGE_ROOT_UNSAFE", "私有存储根目录异常", 500);
  }
  const rel = path.relative(root, absPath);
  const segments = rel.split(path.sep).filter(Boolean);
  let cursor = root;
  // Every segment EXCEPT the final file must be a directory and not a link.
  for (let i = 0; i < segments.length - 1; i++) {
    cursor = path.join(cursor, segments[i]);
    const stat = await lstat(cursor).catch(() => null);
    if (!stat) return; // not-yet-existing intermediate is allowed; creation is safe
    if (stat.isSymbolicLink()) throw new V5ApiError("PATH_UNSAFE", "路径包含符号链接", 500);
    if (!stat.isDirectory()) throw new V5ApiError("PATH_UNSAFE", "路径包含非目录节点", 500);
  }
}

async function fileFingerprint(absPath: string): Promise<{ sha256: string; mtimeMs: number; sizeBytes: number } | null> {
  const stat = await lstat(absPath).catch(() => null);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
  const hash = createHash("sha256");
  const handle = await (await import("node:fs/promises")).open(absPath, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      hash.update(buf.subarray(0, bytesRead));
    }
    const after = await lstat(absPath);
    const opened = await handle.stat();
    if (after.isSymbolicLink() || after.ino !== stat.ino || after.dev !== stat.dev || opened.ino !== stat.ino || opened.dev !== stat.dev || after.mtimeMs !== stat.mtimeMs || after.size !== stat.size || total !== stat.size) throw new V5ApiError("FILE_CHANGED", "文件在核对期间发生变化，请重新预览", 409);
    return { sha256: hash.digest("hex"), mtimeMs: stat.mtimeMs, sizeBytes: total };
  } finally {
    await handle.close();
  }
}

function sameCandidate(a: BackupEntry, b: { sha256: string; mtimeMs: number; sizeBytes: number }): boolean {
  return a.sha256 === b.sha256 && a.sizeBytes === b.sizeBytes && Math.abs(a.mtimeMs - b.mtimeMs) < 1;
}

async function referencesExcluding(excludeIds: string[]): Promise<Set<string>> {
  return collectStorageReferences(prisma, { excludeMaintenanceJobIds: excludeIds });
}

interface JobRow {
  id: string;
  kind: string;
  status: string;
  createdByAdminId: string | null;
  expiresAt: Date | null;
  input: Prisma.JsonValue;
  result: Prisma.JsonValue;
  createdAt: Date;
}

async function loadJob(jobId: string): Promise<JobRow> {
  const job = await prisma.dataMaintenanceJob.findUnique({
    where: { id: jobId },
    select: { id: true, kind: true, status: true, createdByAdminId: true, expiresAt: true, input: true, result: true, createdAt: true },
  });
  if (!job) throw new V5ApiError("JOB_NOT_FOUND", "清理任务不存在", 404);
  return job as JobRow;
}

function parsePreviewInput(input: Prisma.JsonValue): PreviewInputJson | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const obj = input as Record<string, unknown>;
  if (typeof obj.rootDigest !== "string" || typeof obj.reason !== "string" || typeof obj.requestKey !== "string") return null;
  if (typeof obj.minAgeMs !== "number" || !Array.isArray(obj.candidates)) return null;
  const counts = obj.counts as Record<string, unknown> | undefined;
  if (!counts || typeof counts.referenced !== "number" || typeof counts.recent !== "number" || typeof counts.unsafe !== "number") return null;
  const candidates: BackupEntry[] = [];
  for (const raw of obj.candidates) {
    if (!raw || typeof raw !== "object") return null;
    const c = raw as Record<string, unknown>;
    if (typeof c.key !== "string" || typeof c.sha256 !== "string") return null;
    if (typeof c.mtimeMs !== "number" || typeof c.sizeBytes !== "number") return null;
    const normalized = normalizeStorageKeyCandidate(c.key);
    if (!normalized || normalized !== c.key) return null;
    candidates.push({ key: normalized, sha256: c.sha256, mtimeMs: c.mtimeMs, sizeBytes: c.sizeBytes });
  }
  return {
    rootDigest: obj.rootDigest,
    reason: obj.reason,
    requestKey: obj.requestKey,
    executePhase: parsePhaseKey(obj.executePhase),
    restorePhase: parsePhaseKey(obj.restorePhase),
    minAgeMs: obj.minAgeMs,
    candidates,
    counts: { referenced: counts.referenced, recent: counts.recent, unsafe: counts.unsafe },
    scanned: typeof obj.scanned === "number" ? obj.scanned : 0,
    complete: obj.complete === true,
  };
}

async function readJournal(jobId: string): Promise<JournalJson> {
  // We piggyback the journal in result.  In practice the journal is written as
  // `result: { journal: {...}, ... }` to survive intermediate crashes without a
  // schema migration.  The public surface still hides it from list responses.
  const row = await prisma.dataMaintenanceJob.findUnique({ where: { id: jobId }, select: { result: true } });
  const result = row?.result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const obj = result as Record<string, unknown>;
    const journal = obj.journal as Record<string, unknown> | undefined;
    if (journal && Array.isArray(journal.moves)) {
      const moves: JournalJson["moves"] = [];
      for (const raw of journal.moves) {
        if (!raw || typeof raw !== "object") continue;
        const m = raw as Record<string, unknown>;
        if (typeof m.key !== "string" || typeof m.status !== "string") continue;
        if (m.status === "moved" || m.status === "pending" || m.status === "restored") {
          moves.push({ key: m.key, status: m.status });
        }
      }
      return { moves };
    }
  }
  return { moves: [] };
}

async function writeJournal(jobId: string, journal: JournalJson, resultExtras: Partial<ResultJson>): Promise<void> {
  const merged: Record<string, unknown> = {
    moved: resultExtras.moved ?? [],
    refused: resultExtras.refused ?? [],
    failed: resultExtras.failed === true,
    journal,
  };
  if (resultExtras.error) merged.error = resultExtras.error;
  await prisma.dataMaintenanceJob.update({
    where: { id: jobId },
    data: { result: merged as unknown as Prisma.InputJsonValue },
  });
}

async function ensureQuarantineDir(root: string, jobId: string): Promise<string> {
  await assertSafeAncestors(root, path.join(quarantineRoot(root), jobId));
  await mkdir(jobQuarantineDir(root, jobId), { recursive: true });
  // Re-check after creation to catch a concurrently created symlink.
  await assertSafeAncestors(root, path.join(quarantineRoot(root), jobId));
  return jobQuarantineDir(root, jobId);
}

async function ensureParents(absPath: string): Promise<void> {
  await mkdir(path.dirname(absPath), { recursive: true });
}

async function exists(absPath: string): Promise<boolean> {
  return (await lstat(absPath).catch(() => null)) !== null;
}

/**
 * Move a file into quarantine without deleting it. Idempotent: if the source
 * is gone and the destination exists, treat as already-moved.
 */
/**
 * Hardlink `src` to `dst` without ever overwriting an existing `dst`. `link`
 * fails with EEXIST when `dst` already exists, which gives an atomic
 * exclusive-create with no data copy. After both names point at the same
 * inode, unlink the source so the bytes live only at `dst`. The final link is
 * always created fresh (never by rename onto an existing name).
 *
 * Returns observed state:
 *  - "ok": moved now
 *  - "already": src gone, dst present with matching content (idempotent retry)
 */
async function moveNoOverwrite(src: string, dst: string): Promise<"ok" | "already"> {
  try {
    await link(src, dst);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      // dst already exists. Only treat as already-moved when src is also gone
      // (a prior crash completed the link+unlink). Otherwise refuse to clobber.
      const srcStat = await lstat(src).catch(() => null);
      const dstStat = await lstat(dst).catch(() => null);
      if (!srcStat && dstStat) return "already";
      throw new V5ApiError("QUARANTINE_CONFLICT", "目标位置已存在同名文件", 409);
    }
    if (code === "ENOENT") {
      const dstStat = await lstat(dst).catch(() => null);
      if (dstStat) return "already";
      throw new V5ApiError("FILE_MISSING", "源文件已不存在", 409);
    }
    // EXDEV (cross-device): tmp/root are on the same fs by contract; surface it.
    throw err;
  }
  // Ensure the link succeeded by verifying the two names share an inode, then
  // remove the source name so only the destination remains.
  const srcStat = await lstat(src);
  const dstStat = await lstat(dst);
  if (srcStat.ino !== dstStat.ino || srcStat.dev !== dstStat.dev) {
    throw new V5ApiError("LINK_MISMATCH", "硬链接校验失败", 500);
  }
  await unlink(src);
  return "ok";
}

/** True when both names point at the same inode + device (hardlink pair). */
async function sameInode(a: string, b: string): Promise<boolean> {
  const sa = await lstat(a).catch(() => null);
  const sb = await lstat(b).catch(() => null);
  if (!sa || !sb || sa.isSymbolicLink() || sb.isSymbolicLink()) return false;
  return sa.ino === sb.ino && sa.dev === sb.dev;
}

async function moveToQuarantine(root: string, jobId: string, key: string): Promise<"moved" | "already"> {
  const src = path.join(root, ...key.split("/"));
  const dst = quarantinePathFor(root, jobId, key);
  await assertSafeAncestors(root, src);
  await assertSafeAncestors(root, dst);
  await ensureParents(dst);
  await assertSafeAncestors(root, dst);
  const outcome = await moveNoOverwrite(src, dst);
  return outcome === "ok" ? "moved" : "already";
}

async function restoreFromQuarantine(root: string, jobId: string, key: string): Promise<"restored" | "already"> {
  const src = quarantinePathFor(root, jobId, key);
  const dst = path.join(root, ...key.split("/"));
  await assertSafeAncestors(root, src);
  await assertSafeAncestors(root, dst);
  await ensureParents(dst);
  await assertSafeAncestors(root, dst);
  const outcome = await moveNoOverwrite(src, dst);
  return outcome === "ok" ? "restored" : "already";
}

/**
 * Remove empty directories under a job's quarantine dir, but never walk or
 * unlink anything outside the private root. Uses lstat+readdir with symlink
 * rejection so a crafted path cannot recurse into unmanaged data.
 */
async function pruneEmptyDirs(root: string, jobId: string): Promise<void> {
  const dir = jobQuarantineDir(root, jobId);
  if (!isPathInside(root, dir)) return;
  const walk = async (abs: string): Promise<boolean> => {
    if (!isPathInside(root, abs)) return false;
    const stat = await lstat(abs).catch(() => null);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const entries = await readdir(abs, { withFileTypes: true }).catch(() => null);
    if (!entries) return false;
    let empty = true;
    for (const e of entries) {
      const childAbs = path.join(abs, e.name);
      if (!isPathInside(root, childAbs)) { empty = false; continue; }
      if (e.isDirectory() && !e.isSymbolicLink()) {
        const childEmpty = await walk(childAbs);
        if (!childEmpty) empty = false;
      } else empty = false;
    }
    if (empty) {
      // Only remove directories, never files; rmdir fails on non-empty.
      await rmdir(abs).catch(() => undefined);
      return true;
    }
    return false;
  };
  await walk(dir);
}

function publicCandidateList(candidates: BackupEntry[]): { key: string; sizeBytes: number; mtimeMs: number; sha256: string }[] {
  return candidates.map((c) => ({ key: c.key, sizeBytes: c.sizeBytes, mtimeMs: c.mtimeMs, sha256: c.sha256 }));
}

export interface StorageCleanupPreviewResult {
  jobId: string;
  counts: { candidates: number; referenced: number; recent: number; unsafe: number; scanned: number };
  candidates: { key: string; sizeBytes: number; mtimeMs: number; sha256: string }[];
  expiresAt: string;
}

function namespaceFor(adminId: string, requestKey: string): string {
  return `storage-preview:${adminId}:${requestKey}`;
}

function resultFromParsed(id: string, parsed: PreviewInputJson, expiresAt: Date): StorageCleanupPreviewResult {
  return {
    jobId: id,
    counts: {
      candidates: parsed.candidates.length,
      referenced: parsed.counts.referenced,
      recent: parsed.counts.recent,
      unsafe: parsed.counts.unsafe,
      scanned: parsed.scanned,
    },
    candidates: publicCandidateList(parsed.candidates),
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * Load the row that owns the namespace unique key. Returns null for absent.
 * The unique index on `requestKey` makes this a definitive lookup regardless of
 * status, so an expired or consumed preview is detected immediately and we
 * never attempt a second `create` that would surface P2002.
 */
async function findPreviewByNamespace(
  adminId: string,
  requestKey: string,
): Promise<{ id: string; kind: string; createdByAdminId: string | null; input: Prisma.JsonValue; expiresAt: Date | null; status: string } | null> {
  return prisma.dataMaintenanceJob.findUnique({
    where: { requestKey: namespaceFor(adminId, requestKey) },
    select: { id: true, kind: true, createdByAdminId: true, input: true, expiresAt: true, status: true },
  });
}

/**
 * Inner preview worker. Assumes no lock is held; idempotency is guaranteed by a
 * name-space unique lookup BEFORE any write inside the advisory wrapper below.
 */
async function doPreview(actor: Actor, input: PreviewInput): Promise<StorageCleanupPreviewResult> {
  const adminId = await requireSuper(actor);
  const reason = assertReason(input?.reason);
  const requestKey = assertRequestKey(input?.requestKey);
  const root = resolveRoot();
  const digest = rootDigest(root);
  const namespace = namespaceFor(adminId, requestKey);

  const existing = await findPreviewByNamespace(adminId, requestKey);
  if (existing) {
    if (existing.kind !== JOB_KIND || existing.createdByAdminId !== adminId) {
      throw new V5ApiError("PREVIEW_NAMESPACE_CONFLICT", "请求标识已被占用", 409);
    }
    const parsed = parsePreviewInput(existing.input);
    if (!parsed) throw new V5ApiError("JOB_CORRUPT", "任务数据损坏", 500);
    if (parsed.requestKey !== requestKey) {
      throw new V5ApiError("PREVIEW_NAMESPACE_CONFLICT", "请求标识已被占用", 409);
    }
    if (parsed.rootDigest !== digest) {
      throw new V5ApiError("ROOT_CHANGED", "私有存储根目录已变更，请重新预览", 409);
    }
    if (parsed.reason !== reason) {
      throw new V5ApiError("REASON_MISMATCH", "操作原因与已记录的不一致", 409);
    }
    if (existing.status !== "PREVIEW") {
      throw new V5ApiError("PREVIEW_USED", "该预览已被其他操作使用，请重新预览", 409);
    }
    if (!existing.expiresAt || existing.expiresAt.getTime() <= Date.now()) {
      throw new V5ApiError("PREVIEW_EXPIRED", "预览已过期，请重新预览", 409);
    }
    return resultFromParsed(existing.id, parsed, existing.expiresAt);
  }

  // Preview must see the full disk; current job has no backups yet, so no exclusions.
  const references = await referencesExcluding([]);
  const scan = await scanStorageFiles(root, references, { minAgeMs: MIN_SAFE_MUTATION_AGE_MS, maxFiles: SCAN_MAX_FILES });
  if (!scan.complete) {
    throw new V5ApiError("SCAN_INCOMPLETE", "文件数量超过上限，扫描未完成，请稍后重试", 409);
  }
  if (scan.candidates.length > PREVIEW_MAX_CANDIDATES) {
    throw new V5ApiError("TOO_MANY_CANDIDATES", `候选文件超过 ${PREVIEW_MAX_CANDIDATES} 个，请分批处理`, 400);
  }

  const entries: BackupEntry[] = scan.candidates.map((c: StorageCandidate) => ({
    key: c.key,
    sha256: c.sha256,
    mtimeMs: c.mtimeMs,
    sizeBytes: c.sizeBytes,
  }));

  const previewInput: PreviewInputJson = {
    rootDigest: digest,
    reason,
    requestKey,
    minAgeMs: MIN_SAFE_MUTATION_AGE_MS,
    candidates: entries,
    counts: scan.kept,
    scanned: scan.scanned,
    complete: scan.complete,
  };

  const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS);
  try {
    const created = await prisma.dataMaintenanceJob.create({
      data: {
        kind: JOB_KIND,
        status: "PREVIEW",
        createdByAdminId: adminId,
        requestKey: namespace,
        preview: { candidates: entries.length, scanned: scan.scanned },
        backup: { candidates: entries } as unknown as Prisma.InputJsonValue,
        expiresAt,
        input: previewInput as unknown as Prisma.InputJsonValue,
        result: { moved: [], refused: [], failed: false, journal: { moves: [] } } as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });

    await recordAdminAction({
      adminId,
      action: "storage.cleanup.preview",
      targetType: "DataMaintenanceJob",
      targetId: created.id,
      detail: { reason, rootDigest: digest, candidates: entries.length, scanned: scan.scanned },
      ip: IP_HINT,
    });

    return resultFromParsed(created.id, previewInput, expiresAt);
  } catch (err) {
    // A concurrent write on a different connection may still race past the
    // pre-check. Reflect the exact same semantics as the early branch so the
    // caller sees the same 409 instead of a bare P2002.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const raced = await findPreviewByNamespace(adminId, requestKey);
      const parsed = raced ? parsePreviewInput(raced.input) : null;
      if (raced && parsed && parsed.reason === reason && parsed.rootDigest === digest) {
        if (raced.status !== "PREVIEW") throw new V5ApiError("PREVIEW_USED", "该预览已被其他操作使用，请重新预览", 409);
        if (!raced.expiresAt || raced.expiresAt.getTime() <= Date.now()) {
          throw new V5ApiError("PREVIEW_EXPIRED", "预览已过期，请重新预览", 409);
        }
        return resultFromParsed(raced.id, parsed, raced.expiresAt);
      }
      throw new V5ApiError("REASON_MISMATCH", "操作原因与已记录的不一致", 409);
    }
    throw err;
  }
}

/**
 * Create a PREVIEW job capturing the current orphan candidate set.
 *
 * Idempotency contract:
 *  - Same `(adminId, requestKey)` namespace is unique by DB constraint.
 *  - Concurrent callers with the same payload return exactly one row.
 *  - Reusing a key after expiry returns PREVIEW_EXPIRED (409), no new row.
 *  - Reusing a key after the preview was consumed returns PREVIEW_USED (409).
 *  - Reusing a key with a different reason returns REASON_MISMATCH (409).
 *
 * Serialization: the namespace-scoped advisory lock prevents the read-then-
 * insert window from ever surfacing a raw P2002; the catch branch is defense
 * in depth for callers that bypass the lock (e.g. retries after crash).
 */
const previewQueues = new Map<string, Promise<StorageCleanupPreviewResult>>();

export async function previewStorageCleanup(actor: Actor, input: PreviewInput): Promise<StorageCleanupPreviewResult> {
  // Resolve identity+key before locking so an invalid payload fails fast.
  const adminId = await requireSuper(actor);
  const requestKey = assertRequestKey(input?.requestKey);
  const lockKey = `storage-preview-lock:${namespaceFor(adminId, requestKey)}`;
  // Local duplicate requests wait without occupying a database connection.
  // The database lock still protects requests from another server process.
  const prior = previewQueues.get(lockKey);
  const task = (prior ? prior.then(() => undefined, () => undefined) : Promise.resolve())
    .then(() => withJobLock(lockKey, async () => doPreview(actor, input)));
  previewQueues.set(lockKey, task);
  try { return await task; }
  finally { if (previewQueues.get(lockKey) === task) previewQueues.delete(lockKey); }
}

export interface StorageCleanupExecuteResult {
  jobId: string;
  status: "EXECUTED" | "FAILED";
  moved: { key: string; sha256: string; sizeBytes: number; mtimeMs: number }[];
  refused: { key: string; reason: string }[];
  alreadyMoved: number;
}

/** Load the private phase binding for a phase; null when never bound. */
async function loadPhaseKey(jobId: string, phase: "executePhase" | "restorePhase"): Promise<PhaseKey | null> {
  const row = await prisma.dataMaintenanceJob.findUnique({ where: { id: jobId }, select: { input: true } });
  const parsed = parsePreviewInput(row?.input ?? null);
  if (!parsed) return null;
  return phase === "executePhase" ? parsed.executePhase ?? null : parsed.restorePhase ?? null;
}

/**
 * Bind a phase key into the private input without touching the preview
 * fingerprint fields (reason/requestKey/candidates stay untouched).
 *
 * Idempotency rules:
 *  - Same requestKey + same reason  -> replay, return bound (no rewrite).
 *  - Same requestKey + different reason -> 409 REASON_MISMATCH.
 *  - Different fresh requestKey + same reason -> replay of the same phase
 *    operation, allowed; the existing bound phase wins (no rewrite).
 *  - Different fresh requestKey + different reason -> 409 REQUEST_KEY_MISMATCH,
 *    because this is definitively a new (conflicting) operation.
 *
 * The preview requestKey is intentionally NOT required here so a fresh browser
 * that only knows the jobId can resume the originally bound operation.
 */
async function bindPhaseKey(jobId: string, phase: "executePhase" | "restorePhase", incoming: PhaseKey): Promise<PhaseKey> {
  const bound = await loadPhaseKey(jobId, phase);
  if (bound) {
    if (bound.reason !== incoming.reason) {
      throw new V5ApiError("REASON_MISMATCH", "操作原因与已记录的不一致", 409);
    }
    if (bound.requestKey === incoming.requestKey) return bound;
    // Different key but same meaning: this is a resume; the original binding
    // governs and is preserved so retries stay idempotent.
    return bound;
  }
  // First call for this phase: persist without overwriting preview fields.
  const row = await prisma.dataMaintenanceJob.findUnique({ where: { id: jobId }, select: { input: true } });
  const inputObj = row?.input;
  if (!inputObj || typeof inputObj !== "object" || Array.isArray(inputObj)) {
    throw new V5ApiError("JOB_CORRUPT", "任务数据损坏", 500);
  }
  const nextInput: Record<string, unknown> = { ...(inputObj as Record<string, unknown>) };
  nextInput[phase] = { requestKey: incoming.requestKey, reason: incoming.reason };
  await prisma.dataMaintenanceJob.update({
    where: { id: jobId },
    data: { input: nextInput as unknown as Prisma.InputJsonValue },
  });
  return incoming;
}

async function withJobLock<T>(jobId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${jobId})) AS locked
      `;
      const acquired = Array.isArray(locked) && locked[0]?.locked === true;
      if (!acquired) {
        throw new V5ApiError("JOB_BUSY", "清理任务正在处理", 409);
      }
      return fn(tx);
    },
    { timeout: LOCK_TIMEOUT_MS, maxWait: 10000 },
  );
}

/**
 * Validate every precondition (creator, kind, root, phase keys) BEFORE any
 * status claim. Returns the parsed job + governing phase key so the inner
 * worker can do its own durable claim under the advisory lock.
 */
async function prepareExecute(
  actor: Actor,
  input: ExecuteInput,
): Promise<{ adminId: string; jobId: string; job: JobRow; parsed: PreviewInputJson; phase: PhaseKey; root: string }> {
  const adminId = await requireSuper(actor);
  const jobId = typeof input?.jobId === "string" ? input.jobId : "";
  if (!jobId) throw new V5ApiError("INVALID_JOB_ID", "任务标识无效", 400);
  const reason = assertReason(input?.reason);
  const incomingKey = optionalRequestKey(input?.requestKey);
  const root = resolveRoot();
  const digest = rootDigest(root);

  const job = await loadJob(jobId);
  if (job.createdByAdminId !== adminId || job.kind !== JOB_KIND) {
    throw new V5ApiError("JOB_NOT_FOUND", "清理任务不存在", 404);
  }
  const parsed = parsePreviewInput(job.input);
  if (!parsed) throw new V5ApiError("JOB_CORRUPT", "任务数据损坏", 500);
  if (parsed.rootDigest !== digest) throw new V5ApiError("ROOT_CHANGED", "私有存储根目录已变更，请重新预览", 409);

  // Never mutate status before this returns; mismatch leaves job untouched.
  const phase = await bindPhaseKey(jobId, "executePhase", { requestKey: incomingKey, reason });
  return { adminId, jobId, job, parsed, phase, root };
}

/** Runs the inner retry loop; assumes the caller holds the advisory lock. */
async function doExecute(
  adminId: string,
  jobId: string,
  parsed: PreviewInputJson,
  phase: PhaseKey,
  root: string,
  initialStatus: string,
): Promise<StorageCleanupExecuteResult> {
  const deadline = Date.now() + PHASE_FILE_DEADLINE_MS;
  const journal = await readJournal(jobId);
  const movedEntries: BackupEntry[] = [];
  const refused: { key: string; reason: string }[] = [];
  let alreadyMoved = 0;

  try {
    // Ensure the root will be safe before touching anything.
    await assertSafeAncestors(root, path.join(root, "__probe__"));
    await ensureQuarantineDir(root, jobId);

    for (const candidate of parsed.candidates) {
      if (Date.now() > deadline) {
        throw new V5ApiError("DEADLINE_EXCEEDED", "清理超时，可重试续跑", 409);
      }
      const prior = journal.moves.find((m) => m.key === candidate.key);
      if (prior && (prior.status === "moved" || prior.status === "restored")) {
        if (prior.status === "moved") {
          movedEntries.push(candidate);
          alreadyMoved += 1;
        }
        continue;
      }

      // Re-check references just before each move so a concurrent write wins.
      const references = await referencesExcluding([jobId]);
      if (references.has(candidate.key)) {
        refused.push({ key: candidate.key, reason: "REFERENCED" });
        continue;
      }

      const src = path.join(root, ...candidate.key.split("/"));
      await assertSafeAncestors(root, src);
      const dst = quarantinePathFor(root, jobId, candidate.key);
      const fp = await fileFingerprint(src);

      if (!fp) {
        // Source gone. If the quarantine copy exists we must prove it holds the
        // exact previewed bytes (inode-verified) before marking moved; otherwise
        // never silently claim success from a bad backup.
        if (await exists(dst)) {
          const dstat = await lstat(dst).catch(() => null);
          const verified = dstat && !dstat.isSymbolicLink() && dstat.isFile()
            ? await fileFingerprint(dst)
            : null;
          if (!verified || !sameCandidate(candidate, verified)) {
            refused.push({ key: candidate.key, reason: "BACKUP_MISMATCH" });
            continue;
          }
          journal.moves.push({ key: candidate.key, status: "moved" });
          await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
          movedEntries.push(candidate);
          continue;
        }
        refused.push({ key: candidate.key, reason: "MISSING" });
        continue;
      }
      if (!sameCandidate(candidate, fp)) {
        refused.push({ key: candidate.key, reason: "CHANGED" });
        continue;
      }

      // Predictable recovery: if a prior run moved the file before the journal
      // commit, the destination exists but there is no journal entry. Verify
      // the quarantine copy matches the previewed bytes before accepting it.
      if (await exists(dst)) {
        const verified = await fileFingerprint(dst);
        if (!verified || !sameCandidate(candidate, verified)) {
          refused.push({ key: candidate.key, reason: "BACKUP_MISMATCH" });
          continue;
        }
        journal.moves.push({ key: candidate.key, status: "moved" });
        await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
        movedEntries.push(candidate);
        continue;
      }

      // Re-verify after the handle read; a concurrent writer could have swapped
      // the file between hashing and moving.
      const post = await fileFingerprint(src);
      if (!post || !sameCandidate(candidate, post)) {
        refused.push({ key: candidate.key, reason: "CHANGED" });
        continue;
      }

      try {
        const result = await moveToQuarantine(root, jobId, candidate.key);
        if (result === "moved" || result === "already") {
          // Verify the destination now matches the previewed bytes.
          const moved = await fileFingerprint(dst);
          if (!moved || !sameCandidate(candidate, moved)) {
            refused.push({ key: candidate.key, reason: "BACKUP_MISMATCH" });
            continue;
          }
          journal.moves.push({ key: candidate.key, status: "moved" });
          await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
          movedEntries.push(candidate);
        }
      } catch (err) {
        const reason = err instanceof V5ApiError ? err.code : "MOVE_FAILED";
        refused.push({ key: candidate.key, reason });
      }
    }

    await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
    await prisma.dataMaintenanceJob.update({
      where: { id: jobId },
      data: { status: "EXECUTED", result: { moved: movedEntries, refused, failed: false, journal } as unknown as Prisma.InputJsonValue },
    });

    await recordAdminAction({
      adminId,
      action: "storage.cleanup.execute",
      targetType: "DataMaintenanceJob",
      targetId: jobId,
      detail: { reason: phase.reason, moved: movedEntries.length, refused: refused.length, alreadyMoved, resumedFrom: initialStatus },
      ip: IP_HINT,
    });

    return {
      jobId,
      status: "EXECUTED",
      moved: movedEntries.map((c) => ({ key: c.key, sha256: c.sha256, sizeBytes: c.sizeBytes, mtimeMs: c.mtimeMs })),
      refused,
      alreadyMoved,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN";
    await prisma.dataMaintenanceJob.update({
      where: { id: jobId },
      data: { status: "FAILED", result: { moved: movedEntries, refused, failed: true, error: message, journal } as unknown as Prisma.InputJsonValue },
    }).catch(() => undefined);
    await recordAdminAction({
      adminId,
      action: "storage.cleanup.execute.failed",
      targetType: "DataMaintenanceJob",
      targetId: jobId,
      detail: { reason: phase.reason, moved: movedEntries.length, refused: refused.length, error: message },
      ip: IP_HINT,
    }).catch(() => undefined);
    throw new V5ApiError("CLEANUP_FAILED", "清理未完成，已保留可恢复部分，可重试", 500);
  }
}

/**
 * Execute a previously previewed cleanup job. Durable journaling ensures a
 * retry after a crash resumes from the last committed move instead of
 * duplicating or silently skipping files. Serialized per-job with a
 * transactional advisory lock so a crashed EXECUTING state is provably stale.
 */
export async function executeStorageCleanup(actor: Actor, input: ExecuteInput): Promise<StorageCleanupExecuteResult> {
  const lockJobId = input.jobId;
  return withJobLock(lockJobId, async (tx) => {
    const prepared = await prepareExecute(actor, input);
    // Under the lock the previously EXECUTING row must be from a crashed call.
    const row = await tx.dataMaintenanceJob.findUnique({
      where: { id: prepared.jobId },
      select: { status: true, expiresAt: true, result: true },
    });
    if (!row) throw new V5ApiError("JOB_NOT_FOUND", "清理任务不存在", 404);
    const status = row.status;
    const result = parseResult(row.result);

    // Same completed phase retries always return the recorded result.
    if (status === "EXECUTED" && result && !result.failed) {
      return {
        jobId: prepared.jobId,
        status: "EXECUTED" as const,
        moved: result.moved,
        refused: result.refused,
        alreadyMoved: 0,
      };
    }

    if (status === "PREVIEW") {
      if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
        throw new V5ApiError("PREVIEW_EXPIRED", "预览已过期，请重新预览", 409);
      }
    } else if (status !== "FAILED" && status !== "EXECUTING") {
      throw new V5ApiError("JOB_NOT_EXECUTABLE", "任务状态不允许执行", 409);
    }

    // Claim inside the lock. EXECUTING here means a crashed prior call, so
    // resuming from the durable journal is safe; the lock excludes live runs.
    const previousStatus = status;
    const claim = await prisma.dataMaintenanceJob.updateMany({
      where: { id: prepared.jobId, status },
      data: { status: "EXECUTING" },
    });
    if (claim.count === 0) {
      throw new V5ApiError("JOB_BUSY", "清理任务正在执行", 409);
    }

    return doExecute(prepared.adminId, prepared.jobId, prepared.parsed, prepared.phase, prepared.root, previousStatus);
  });
}

function parseResult(raw: Prisma.JsonValue): ResultJson | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const moved = Array.isArray(obj.moved) ? (obj.moved as unknown[]) : [];
  const refused = Array.isArray(obj.refused) ? (obj.refused as unknown[]) : [];
  const movedOut: BackupEntry[] = [];
  for (const m of moved) {
    if (!m || typeof m !== "object") continue;
    const r = m as Record<string, unknown>;
    if (typeof r.key !== "string" || typeof r.sha256 !== "string" || typeof r.mtimeMs !== "number" || typeof r.sizeBytes !== "number") continue;
    movedOut.push({ key: r.key, sha256: r.sha256, mtimeMs: r.mtimeMs, sizeBytes: r.sizeBytes });
  }
  const refusedOut: { key: string; reason: string }[] = [];
  for (const r of refused) {
    if (!r || typeof r !== "object") continue;
    const rr = r as Record<string, unknown>;
    if (typeof rr.key === "string" && typeof rr.reason === "string") refusedOut.push({ key: rr.key, reason: rr.reason });
  }
  return { moved: movedOut, refused: refusedOut, failed: obj.failed === true, error: typeof obj.error === "string" ? obj.error : undefined };
}

export interface StorageCleanupRestoreResult {
  jobId: string;
  status: "RESTORED" | "PARTIAL";
  restored: { key: string }[];
  refused: { key: string; reason: string }[];
}

async function prepareRestore(
  actor: Actor,
  input: ExecuteInput,
): Promise<{ adminId: string; jobId: string; job: JobRow; parsed: PreviewInputJson; phase: PhaseKey; root: string }> {
  const adminId = await requireSuper(actor);
  const jobId = typeof input?.jobId === "string" ? input.jobId : "";
  if (!jobId) throw new V5ApiError("INVALID_JOB_ID", "任务标识无效", 400);
  const reason = assertReason(input?.reason);
  const incomingKey = optionalRequestKey(input?.requestKey);
  const root = resolveRoot();
  const digest = rootDigest(root);

  const job = await loadJob(jobId);
  if (job.createdByAdminId !== adminId || job.kind !== JOB_KIND) {
    throw new V5ApiError("JOB_NOT_FOUND", "清理任务不存在", 404);
  }
  const parsed = parsePreviewInput(job.input);
  if (!parsed) throw new V5ApiError("JOB_CORRUPT", "任务数据损坏", 500);
  if (parsed.rootDigest !== digest) throw new V5ApiError("ROOT_CHANGED", "私有存储根目录已变更，无法恢复", 409);

  const phase = await bindPhaseKey(jobId, "restorePhase", { requestKey: incomingKey, reason });
  return { adminId, jobId, job, parsed, phase, root };
}

/** Restored keys recorded in the durable journal (survives result rollback). */
async function readRestoredKeys(jobId: string): Promise<{ key: string }[]> {
  const journal = await readJournal(jobId);
  return journal.moves.filter((m) => m.status === "restored").map((m) => ({ key: m.key }));
}

/**
 * All keys that were actually moved per the durable journal. A file moved
 * BEFORE its journal commit still has a `moved` entry only after commit; a file
 * moved without any journal entry (crash between link and journal write) is
 * recovered here by treating any file physically present in our quarantine dir
 * as a restore candidate, keyed from the previewed candidate list.
 */
async function collectRestoreCandidates(
  root: string,
  jobId: string,
  movedEntries: BackupEntry[],
  parsed: PreviewInputJson,
  journal: JournalJson,
): Promise<BackupEntry[]> {
  const byKey = new Map<string, BackupEntry>();
  for (const e of movedEntries) byKey.set(e.key, e);
  // Include any journaled "moved" key backed by a preview candidate, even if
  // result.moved was truncated by an earlier crash.
  for (const m of journal.moves) {
    if (m.status !== "moved") continue;
    if (byKey.has(m.key)) continue;
    const candidate = parsed.candidates.find((c) => c.key === m.key);
    if (candidate) byKey.set(m.key, candidate);
  }
  // Include physically quarantined files whose key matches a preview candidate.
  const dir = jobQuarantineDir(root, jobId);
  const walk = async (abs: string, rel: string): Promise<void> => {
    if (!isPathInside(root, abs)) return;
    const stat = await lstat(abs).catch(() => null);
    if (!stat || stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      const entries = await readdir(abs, { withFileTypes: true }).catch(() => null);
      if (!entries) return;
      for (const e of entries) {
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        await walk(path.join(abs, e.name), childRel);
      }
      return;
    }
    if (!stat.isFile()) return;
    if (rel.length === 0) return;
    if (byKey.has(rel)) return;
    const candidate = parsed.candidates.find((c) => c.key === rel);
    if (candidate) byKey.set(rel, candidate);
  };
  await walk(dir, "");
  return Array.from(byKey.values());
}

async function doRestore(
  adminId: string,
  jobId: string,
  parsed: PreviewInputJson,
  phase: PhaseKey,
  root: string,
  initialStatus: string,
  startingResult: ResultJson | null,
): Promise<StorageCleanupRestoreResult> {
  const deadline = Date.now() + PHASE_FILE_DEADLINE_MS;
  const movedEntries = startingResult?.moved ?? [];
  const journal = await readJournal(jobId);
  const restored: { key: string }[] = [];
  const refused: { key: string; reason: string }[] = [];

  try {
    await assertSafeAncestors(root, path.join(root, "__probe__"));

    const candidatesToRestore = await collectRestoreCandidates(root, jobId, movedEntries, parsed, journal);

    for (const entry of candidatesToRestore) {
      if (Date.now() > deadline) {
        throw new V5ApiError("DEADLINE_EXCEEDED", "恢复超时，可重试续跑", 409);
      }
      const prior = journal.moves.find((m) => m.key === entry.key);
      if (prior && prior.status === "restored") {
        restored.push({ key: entry.key });
        continue;
      }
      const src = quarantinePathFor(root, jobId, entry.key);
      const dst = path.join(root, ...entry.key.split("/"));
      await assertSafeAncestors(root, src);
      await assertSafeAncestors(root, dst);
      const fp = await fileFingerprint(src);
      if (!fp) {
        if (await exists(dst)) {
          // Already restored in a prior pass; verify bytes match the candidate.
          const dstFp = await fileFingerprint(dst);
          if (!dstFp || !sameCandidate(entry, dstFp)) {
            refused.push({ key: entry.key, reason: "RESTORE_CONFLICT" });
            continue;
          }
          const existing = journal.moves.findIndex((m) => m.key === entry.key);
          if (existing >= 0) journal.moves[existing] = { key: entry.key, status: "restored" };
          else journal.moves.push({ key: entry.key, status: "restored" });
          await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
          restored.push({ key: entry.key });
          continue;
        }
        refused.push({ key: entry.key, reason: "BACKUP_MISSING" });
        continue;
      }
      // Quarantine copy must match previewed bytes; otherwise never fake success.
      if (!sameCandidate(entry, fp)) {
        refused.push({ key: entry.key, reason: "CHANGED" });
        continue;
      }
      // If the original path already has bytes, verify they are the SAME inode
      // (hardlink pair) this job created; otherwise refuse to overwrite.
      if (await exists(dst)) {
        if (await sameInode(src, dst)) {
          // Residual hardlink pair from a crashed run: finish by removing src.
          await unlink(src).catch(() => undefined);
          const existing = journal.moves.findIndex((m) => m.key === entry.key);
          if (existing >= 0) journal.moves[existing] = { key: entry.key, status: "restored" };
          else journal.moves.push({ key: entry.key, status: "restored" });
          await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
          restored.push({ key: entry.key });
          continue;
        }
        const dstFp = await fileFingerprint(dst);
        if (!dstFp || !sameCandidate(entry, dstFp)) {
          refused.push({ key: entry.key, reason: "RESTORE_CONFLICT" });
          continue;
        }
        refused.push({ key: entry.key, reason: "RESTORE_CONFLICT" });
        continue;
      }
      try {
        const result = await restoreFromQuarantine(root, jobId, entry.key);
        if (result === "restored" || result === "already") {
          // Verify restored bytes match original candidate.
          const restoredFp = await fileFingerprint(dst);
          if (!restoredFp || !sameCandidate(entry, restoredFp)) {
            refused.push({ key: entry.key, reason: "RESTORE_CONFLICT" });
            continue;
          }
          const existing = journal.moves.findIndex((m) => m.key === entry.key);
          if (existing >= 0) journal.moves[existing] = { key: entry.key, status: "restored" };
          else journal.moves.push({ key: entry.key, status: "restored" });
          await writeJournal(jobId, journal, { moved: movedEntries, refused, failed: false });
          restored.push({ key: entry.key });
        }
      } catch (err) {
        const reason = err instanceof V5ApiError ? err.code : "RESTORE_FAILED";
        refused.push({ key: entry.key, reason });
      }
    }

    await pruneEmptyDirs(root, jobId);

    const finalStatus = refused.length === 0 ? "RESTORED" : "PARTIAL";
    const restoredKeys = await readRestoredKeys(jobId);
    await prisma.dataMaintenanceJob.update({
      where: { id: jobId },
      data: {
        status: refused.length === 0 ? "RESTORED" : "EXECUTED",
        result: {
          moved: refused.length === 0 ? [] : candidatesToRestore.filter((m) => refused.some((r) => r.key === m.key)),
          refused,
          failed: refused.length > 0,
          journal,
          restoredCount: restoredKeys.length,
          restored: restoredKeys,
        } as unknown as Prisma.InputJsonValue,
      },
    });

    await recordAdminAction({
      adminId,
      action: "storage.cleanup.restore",
      targetType: "DataMaintenanceJob",
      targetId: jobId,
      detail: { reason: phase.reason, restored: restoredKeys.length, refused: refused.length, resumedFrom: initialStatus },
      ip: IP_HINT,
    });

    return { jobId, status: finalStatus, restored: restoredKeys, refused };
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN";
    await prisma.dataMaintenanceJob.update({
      where: { id: jobId },
      data: { status: "FAILED", result: { moved: movedEntries, refused, failed: true, error: message, journal } as unknown as Prisma.InputJsonValue },
    }).catch(() => undefined);
    await recordAdminAction({
      adminId,
      action: "storage.cleanup.restore.failed",
      targetType: "DataMaintenanceJob",
      targetId: jobId,
      detail: { reason: phase.reason, restored: restored.length, refused: refused.length, error: message },
      ip: IP_HINT,
    }).catch(() => undefined);
    throw new V5ApiError("RESTORE_FAILED", "恢复未完成，可重试", 500);
  }
}

/**
 * Restore quarantined files to their original paths. Refuses to overwrite any
 * existing target and verifies the file hash prior to moving. Serialized per
 * job with the shared advisory lock; RESTORING under the lock means a crashed
 * prior call, so resuming from the durable journal is safe.
 */
export async function restoreStorageCleanup(actor: Actor, input: ExecuteInput): Promise<StorageCleanupRestoreResult> {
  const lockJobId = input.jobId;
  return withJobLock(lockJobId, async (tx) => {
    const prepared = await prepareRestore(actor, input);
    const row = await tx.dataMaintenanceJob.findUnique({
      where: { id: prepared.jobId },
      select: { status: true, result: true },
    });
    if (!row) throw new V5ApiError("JOB_NOT_FOUND", "清理任务不存在", 404);
    const status = row.status;
    const result = parseResult(row.result);

    if (status !== "EXECUTED" && status !== "FAILED" && status !== "RESTORED" && status !== "RESTORING") {
      throw new V5ApiError("JOB_NOT_RESTORABLE", "任务状态不允许恢复", 409);
    }

    // Completed restore replays the ORIGINAL restored keys (from journal),
    // not empty results, without any new side effects or reason rewrite.
    if (status === "RESTORED") {
      const restoredKeys = await readRestoredKeys(prepared.jobId);
      return { jobId: prepared.jobId, status: "RESTORED" as const, restored: restoredKeys, refused: [] };
    }

    const claim = await prisma.dataMaintenanceJob.updateMany({
      where: { id: prepared.jobId, status },
      data: { status: "RESTORING" },
    });
    if (claim.count === 0) {
      throw new V5ApiError("JOB_BUSY", "清理任务正在处理", 409);
    }

    const startingResult = status === "RESTORING" ? result : result;
    return doRestore(prepared.adminId, prepared.jobId, prepared.parsed, prepared.phase, prepared.root, status, startingResult);
  });
}

export interface StorageCleanupJobSummary {
  jobId: string;
  status: "PREVIEW" | "EXECUTING" | "EXECUTED" | "FAILED" | "RESTORED" | "RESTORING" | "EXPIRED";
  createdAt: string;
  expiresAt: string | null;
  reason: string;
  /** Safe reason for resuming the execute phase (bound privately); null pre-bind. */
  executeReason: string | null;
  /** Safe reason for resuming the restore phase (bound privately); null pre-bind. */
  restoreReason: string | null;
  counts: { candidates: number; moved: number; refused: number; restored: number };
}

/** List the caller's own latest cleanup jobs. Never exposes backup JSON. */
export async function listStorageCleanupJobs(actor: Actor): Promise<{ jobs: StorageCleanupJobSummary[] }> {
  const adminId = await requireSuper(actor);
  const rows = await prisma.dataMaintenanceJob.findMany({
    where: { kind: JOB_KIND, createdByAdminId: adminId },
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT,
    select: { id: true, status: true, input: true, result: true, createdAt: true, expiresAt: true },
  });

  const jobs: StorageCleanupJobSummary[] = [];
  for (const row of rows) {
    const parsed = parsePreviewInput(row.input);
    const result = parseResult(row.result);
    const resultObj = (row.result && typeof row.result === "object" && !Array.isArray(row.result)) ? row.result as Record<string, unknown> : {};
    const restoredCount = typeof resultObj.restoredCount === "number" ? resultObj.restoredCount : 0;
    const status = ((): StorageCleanupJobSummary["status"] => {
      if (row.status === "PREVIEW" && row.expiresAt && row.expiresAt.getTime() <= Date.now()) return "EXPIRED";
      if (row.status === "PREVIEW" || row.status === "EXECUTING" || row.status === "EXECUTED" || row.status === "FAILED" || row.status === "RESTORED" || row.status === "RESTORING") return row.status;
      return "FAILED";
    })();
    jobs.push({
      jobId: row.id,
      status,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      reason: parsed?.reason ?? "",
      // Bound phase reasons only; never raw keys/private backup material.
      executeReason: parsed?.executePhase?.reason ?? null,
      restoreReason: parsed?.restorePhase?.reason ?? null,
      counts: {
        candidates: parsed?.candidates.length ?? 0,
        moved: result?.moved.length ?? 0,
        refused: result?.refused.length ?? 0,
        restored: restoredCount,
      },
    });
  }
  return { jobs };
}

/** Exposed only so tests can type the job row shape without reaching into Prisma internals. */
export type StorageCleanupJobKind = typeof JOB_KIND;
export type StorageCleanupQuarantineRelative = `${typeof QUARANTINE_DIR}/${string}`;

/** Random id exported for tests that need to exercise idempotent quarantine key generation. */
export function newJobId(): string {
  return randomUUID();
}
