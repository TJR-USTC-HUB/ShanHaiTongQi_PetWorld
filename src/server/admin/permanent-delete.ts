import { createHash, createHmac } from "node:crypto";
import { lstat, unlink } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { recordAdminAction } from "@/server/admin/audit";
import { getManagedResource } from "@/server/admin/data-catalog";
import { collectStorageReferences, normalizeStorageKeyCandidate } from "@/server/admin/storage-inventory";

type Tx = Prisma.TransactionClient;

/** Super-only actor. DB re-verified in every entry point. */
export interface PermanentActor {
  id: string;
  role: "SUPER";
}

interface StorageRef {
  key: string;
  from: string;
}

/** Only these exact model.field locations are treated as file pointers. Any
 * other string in a backup is never treated as a path. */
const TRUSTED_SINGLE_KEY_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ["Media", "storageKey"],
  ["ProviderDocument", "storageKey"],
  ["PetPocketAsset", "storageKey"],
  ["EvidenceV13", "originalObjectKey"],
  ["EvidenceV13", "previewObjectKey"],
];

const TRUSTED_METADATA_KEY_PROPS: ReadonlyArray<readonly [string, string]> = [
  ["PetPocketAsset", "previewStorageKey"],
  ["Media", "previewStorageKey"],
  ["ProviderDocument", "previewStorageKey"],
];

interface StoredGraphRow {
  model: string;
  data: Record<string, unknown>;
}

interface CanonicalBackup {
  rows: StoredGraphRow[];
  detach: StoredGraphRow[];
}

/** Persisted durable manifest stored on the PERMANENT_DELETE job. Contains
 * only key hashes + a plaintext keys list needed to retry (never returned to
 * any UI) plus per-key content hashes. No business正文. */
interface DurableManifest {
  version: 1;
  keys: string[];
  keyHashes: { keyHash: string; contentHash: string | null }[];
  ancestorFileHashes: Record<string, string>;
}

interface PermanentJobInput {
  resource: string;
  id: string;
  sourceJobId: string;
  reason: string;
  canonicalHash: string;
  idempotencyKey: string;
  manifest: DurableManifest;
  planned: number;
  sharedRetained: number;
  backupsCleared: number;
}

function requireSuper(actor: PermanentActor): string {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  if (actor.role !== "SUPER") throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  return actor.id;
}

async function requireSuperDb(actor: PermanentActor): Promise<string> {
  const adminId = requireSuper(actor);
  const admin = await prisma.adminAccount.findUnique({
    where: { id: adminId },
    select: { role: true, status: true },
  });
  if (!admin || admin.role !== "SUPER" || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return adminId;
}

function requireReason(reason: unknown): string {
  if (typeof reason !== "string" || reason.trim().length < 3) {
    throw new V5ApiError("REASON_REQUIRED", "必须填写清除原因（至少 3 个字符）", 400);
  }
  return reason.trim();
}

function requireKey(key: unknown): string {
  if (typeof key !== "string" || key.length < 4) throw new V5ApiError("IDEMPOTENCY_REQUIRED", "必须提供幂等键", 400);
  return key;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => stableStringify(v)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

function canonicalHash(value: unknown): string {
  return createHmac("sha256", "permanent-delete").update(stableStringify(value)).digest("hex");
}

/** Canonical payload for the permanent purge. Binds the confirmation string so
 * a replay with a different confirmation cannot reuse the same key. */
function canonicalPurgeHash(input: {
  resource: string;
  targetId: string;
  jobId: string;
  reason: string;
  confirmation: string;
}): string {
  return canonicalHash({
    resource: input.resource,
    targetId: input.targetId,
    jobId: input.jobId,
    reason: input.reason,
    confirmation: input.confirmation,
  });
}

function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function hashKeys(keys: string[]): string {
  return createHash("sha256").update([...keys].sort().join("\n")).digest("hex");
}

/** Resolve the managed resource from the real catalog. Requires canDelete=true;
 * generic resources (pets/addresses/...) are supported without faking a scope. */
function resolveManagedModel(resource: string): { model: string; delegateName: string; key: string } {
  if (typeof resource !== "string" || resource.length === 0) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "资源类型无效", 400);
  }
  const managed = getManagedResource(resource);
  if (!managed.canDelete) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源不支持彻底删除", 400);
  }
  const delegateName = managed.model.charAt(0).toLowerCase() + managed.model.slice(1);
  return { model: managed.model, delegateName, key: managed.key };
}

/** Load the DELETE_PREVIEW job and verify actor/kind/binding. */
async function loadExecutedJob(
  db: Tx | typeof prisma,
  actorId: string,
  resource: string,
  targetId: string,
  jobId: string,
) {
  const job = await db.dataMaintenanceJob.findUnique({ where: { id: jobId } });
  if (!job || job.createdByAdminId !== actorId || job.kind !== `DELETE_PREVIEW:${resource}`) {
    throw new V5ApiError("PERMANENT_JOB_INVALID", "删除任务不存在或不属于当前管理员", 404);
  }
  const bound = (job.input ?? null) as { id?: unknown; scope?: unknown } | null;
  if (!bound || bound.id !== targetId) {
    throw new V5ApiError("PERMANENT_JOB_INVALID", "删除任务不属于当前记录", 409);
  }
  if (typeof bound.scope === "string" && bound.scope !== resource) {
    throw new V5ApiError("PERMANENT_JOB_INVALID", "删除任务不属于当前记录", 409);
  }
  return job;
}

/** Extract the graph/row backup. Delegated to the standard backup shape written
 * by the generic delete executor. A single-row backup (no graph wrapper) is
 * accepted: it carries a plain row with a matching id. */
function buildCanonicalBackup(raw: unknown, targetId: string, fallbackModel: string): CanonicalBackup | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.rows)) {
    const rows: StoredGraphRow[] = [];
    for (const r0 of obj.rows) {
      if (!r0 || typeof r0 !== "object") continue;
      const r = r0 as Record<string, unknown>;
      if (typeof r.model !== "string" || !r.data || typeof r.data !== "object") continue;
      rows.push({ model: r.model, data: r.data as Record<string, unknown> });
    }
    const detach: StoredGraphRow[] = [];
    if (Array.isArray(obj.detach)) {
      for (const r0 of obj.detach) {
        if (!r0 || typeof r0 !== "object") continue;
        const r = r0 as Record<string, unknown>;
        if (typeof r.model !== "string" || !r.data || typeof r.data !== "object") continue;
        detach.push({ model: r.model, data: r.data as Record<string, unknown> });
      }
    }
    if (rows.length === 0) return null;
    return { rows, detach };
  }
  if (typeof obj.id === "string" && obj.id === targetId) {
    return { rows: [{ model: fallbackModel, data: obj }], detach: [] };
  }
  return null;
}

function collectStorageReferencesFromBackup(backup: CanonicalBackup): StorageRef[] {
  const refs: StorageRef[] = [];
  const seen = new Set<string>();
  const push = (value: unknown, from: string) => {
    if (typeof value !== "string" || value.length === 0) return;
    const normalized = normalizeStorageKeyCandidate(value);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    refs.push({ key: normalized, from });
  };
  const scanRow = (row: StoredGraphRow) => {
    for (const [model, field] of TRUSTED_SINGLE_KEY_FIELDS) {
      if (model !== row.model) continue;
      push(row.data[field], `${model}.${field}`);
    }
    for (const [model, prop] of TRUSTED_METADATA_KEY_PROPS) {
      if (model !== row.model) continue;
      const metadata = row.data.metadata;
      if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
        push((metadata as Record<string, unknown>)[prop], `${model}.metadata.${prop}`);
      }
    }
  };
  for (const row of backup.rows) scanRow(row);
  for (const row of backup.detach) scanRow(row);
  return refs;
}

/** Present-tense check: does the target row still exist? Any delegate resolution
 * or query error is fail-closed (treated as present, blocks the purge). */
async function targetStillExists(db: Tx | typeof prisma, rows: StoredGraphRow[]): Promise<{ model: string; id: string } | null> {
  const client = db as unknown as Record<string, unknown>;
  for (const row of rows) {
    const rawId = row.data.id;
    if (typeof rawId !== "string" || rawId.length === 0) {
      throw new V5ApiError("BACKUP_INVALID", "备份行缺少 id", 500);
    }
    const delegateName = row.model.charAt(0).toLowerCase() + row.model.slice(1);
    const delegate = client[delegateName] as { findUnique?: (args: unknown) => Promise<unknown> } | undefined;
    if (!delegate || typeof delegate.findUnique !== "function") {
      // Unknown model = cannot verify absence => fail closed.
      throw new V5ApiError("BACKUP_INVALID", "无法校验备份行所属模型", 500);
    }
    let found: unknown;
    try {
      found = await delegate.findUnique({ where: { id: rawId }, select: { id: true } });
    } catch (error) {
      throw new V5ApiError("BACKUP_INVALID", "校验目标记录失败", 500, { cause: String((error as Error)?.message ?? error) });
    }
    if (found) return { model: row.model, id: rawId };
  }
  return null;
}

function resolveRoot(): string {
  const raw = process.env.STORAGE_LOCAL_DIR;
  if (!raw || raw.trim().length === 0) throw new V5ApiError("STORAGE_ROOT_MISSING", "私有存储未配置", 500);
  return path.resolve(raw.trim());
}

/** Defence-in-depth: lstat the root itself and reject symlink/non-directory. */
async function assertSafeRoot(root: string): Promise<void> {
  const stat = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new V5ApiError("STORAGE_ROOT_MISSING", "私有存储根目录不存在", 500);
    throw new V5ApiError("STORAGE_ROOT_UNSAFE", "无法读取私有存储根目录", 500);
  });
  if (stat.isSymbolicLink()) throw new V5ApiError("STORAGE_ROOT_UNSAFE", "私有存储根目录是符号链接", 500);
  if (!stat.isDirectory()) throw new V5ApiError("STORAGE_ROOT_UNSAFE", "私有存储根目录不是目录", 500);
}

function assertInsideRoot(root: string, abs: string): void {
  if (abs === root) throw new V5ApiError("PATH_ESCAPE", "私有存储路径越界", 500);
  const withSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (!abs.startsWith(withSep)) throw new V5ApiError("PATH_ESCAPE", "私有存储路径越界", 500);
}

/** Walk every ancestor dir with lstat and reject symlinks / non-directories. */
async function assertSafeAncestors(root: string, abs: string): Promise<void> {
  assertInsideRoot(root, abs);
  const rel = path.relative(root, abs);
  const segments = rel.split(path.sep).filter(Boolean);
  let cursor = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    cursor = path.join(cursor, segments[i]);
    const stat = await lstat(cursor).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw new V5ApiError("PATH_UNSAFE", "无法校验私有存储路径", 500);
    });
    if (!stat) throw new V5ApiError("PATH_UNSAFE", "私有存储目录缺失", 500);
    if (stat.isSymbolicLink()) throw new V5ApiError("PATH_UNSAFE", "路径包含符号链接", 500);
    if (!stat.isDirectory()) throw new V5ApiError("PATH_UNSAFE", "路径包含非目录节点", 500);
  }
}

interface UnlinkOutcome {
  keyHash: string;
  status: "deleted" | "missing" | "failed" | "unsafe";
  errorCode?: string;
}

/** Unlink a single file. Never recurses, never removes directories, refuses
 * symlinks / escapes; only ENOENT counts as already-missing. */
async function unlinkFile(root: string, key: string): Promise<UnlinkOutcome> {
  const keyHash = hashKey(key);
  const abs = path.join(root, ...key.split("/"));
  try {
    assertInsideRoot(root, abs);
    await assertSafeAncestors(root, abs);
    const stat = await lstat(abs).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stat) return { keyHash, status: "missing" };
    if (stat.isSymbolicLink()) return { keyHash, status: "unsafe", errorCode: "SYMLINK" };
    if (!stat.isFile()) return { keyHash, status: "unsafe", errorCode: "NOT_REGULAR_FILE" };
    await unlink(abs);
    return { keyHash, status: "deleted" };
  } catch (error) {
    const code = error instanceof V5ApiError ? error.code : (error as NodeJS.ErrnoException).code ?? "UNLINK_FAILED";
    if (code === "ENOENT") return { keyHash, status: "missing" };
    return { keyHash, status: "failed", errorCode: code };
  }
}

/** Content hash used to bind the durable manifest to current bytes. Returns
 * null on read error (treated as changed => not trustworthy). */
async function contentHashOfFile(root: string, key: string): Promise<string | null> {
  const abs = path.join(root, ...key.split("/"));
  try {
    assertInsideRoot(root, abs);
    await assertSafeAncestors(root, abs);
    const stat = await lstat(abs);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const handle = await (await import("node:fs/promises")).open(abs, "r");
    try {
      const hash = createHash("sha256");
      const buf = Buffer.alloc(1024 * 1024);
      for (;;) {
        const { bytesRead } = await handle.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        hash.update(buf.subarray(0, bytesRead));
      }
      return hash.digest("hex");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

interface PurgeResultPublic {
  purged: true;
  jobId: string;
  filesDeleted: number;
  sharedRetained: number;
  backupsCleared: number;
  warnings: string[];
}

/** 每个备份 key 上仍被其它记录引用的清单（按 keyHash 记录），用于在
 * 任何 unlink 之前做统一共享判定；为空表示可以继续。 */
function findSharedKeys(manifest: DurableManifest, shared: Set<string>): string[] {
  return manifest.keys.filter((key) => shared.has(key));
}

export interface PermanentDeletePreview {
  canPurge: boolean;
  jobId: string;
  recordedId: string;
  backupsToClear: number;
  filesToDelete: number;
  blockedReasons: string[];
  warnings: string[];
}

export interface PurgeInput {
  jobId: string;
  confirmation: string;
  reason: string;
  idempotencyKey: string;
}

/** Build a durable manifest for the supplied key list. Content hashes are
 * captured only for keys that currently resolve to a real file (missing keys
 * record null and are treated as already-gone on retry). */
async function buildManifest(root: string, keys: string[]): Promise<DurableManifest> {
  const keyHashes: DurableManifest["keyHashes"] = [];
  for (const key of keys) {
    const ch = await contentHashOfFile(root, key);
    keyHashes.push({ keyHash: hashKey(key), contentHash: ch });
  }
  return { version: 1, keys: [...keys], keyHashes, ancestorFileHashes: {} };
}

/** Shared-reference scan excluding BOTH the source DELETE_PREVIEW job and the
 * permanent job. The scan runs OUTSIDE any transaction (it is read-only and
 * long). Any error propagates: we never silently treat a scan as complete. */
async function sharedReferencesFor(excludeIds: string[]): Promise<Set<string>> {
  return collectStorageReferences(prisma, { excludeMaintenanceJobIds: excludeIds });
}

/** Lock helper: same advisory lock key as the generic mutation path. */
async function lockResource(tx: Tx, resource: string, id: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`mutate:${resource}:${id}`}))`;
}

function modelKey(model: string): string {
  return model.trim().toLowerCase();
}

/** Gather every (model,id) pair a maintenance job's backup still holds. Handles
 * graph backups (backup.rows / backup.detach), input.graph.rows, and generic
 * single-row backups (model derived from job.kind). Wallet detach rows are never
 * treated as purge targets. */
function collectPendingRowRefs(
  kind: string,
  backup: unknown,
  input: unknown,
  summary: Array<{ model: string; id: string }>,
): Array<{ model: string; id: string }> {
  const out: Array<{ model: string; id: string }> = [];
  const seen = new Set<string>();
  const push = (model: unknown, data: unknown) => {
    if (typeof model !== "string" || model.length === 0) return;
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    const rawId = (data as Record<string, unknown>).id;
    if (typeof rawId !== "string" || rawId.length === 0) return;
    const key = `${modelKey(model)}\u0000${rawId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ model, id: rawId });
  };
  const scanShape = (raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.rows)) {
      for (const r of obj.rows) {
        if (!r || typeof r !== "object") continue;
        push((r as Record<string, unknown>).model, (r as Record<string, unknown>).data);
      }
    }
    if (Array.isArray(obj.detach)) {
      for (const r of obj.detach) {
        if (!r || typeof r !== "object") continue;
        const rr = r as Record<string, unknown>;
        // Wallet detach rows are never purge targets.
        if (typeof rr.model === "string" && modelKey(rr.model) === "wallet") continue;
        push(rr.model, rr.data);
      }
    }
    // Generic single-row backup: row id must match the job's bound input id.
    if (typeof obj.id === "string" && obj.id.length > 0) {
      const fallbackModel = resolveModelFromKind(kind);
      if (fallbackModel) push(fallbackModel, obj);
    }
  };
  scanShape(backup);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const graph = (input as Record<string, unknown>).graph;
    if (graph && typeof graph === "object" && !Array.isArray(graph)) {
      const graphRows = (graph as Record<string, unknown>).rows;
      if (Array.isArray(graphRows)) {
        for (const r of graphRows) {
          if (!r || typeof r !== "object") continue;
          push((r as Record<string, unknown>).model, (r as Record<string, unknown>).data);
        }
      }
    }
  }
  // Preserve summary refs (target itself) in the shared id/model set.
  for (const ref of summary) {
    const key = `${modelKey(ref.model)}\u0000${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ model: ref.model, id: ref.id });
  }
  return out;
}

/** Derive the catalog model from a maintenance job kind (e.g. DELETE_PREVIEW:pet).
 * Returns null when unresolvable. */
function resolveModelFromKind(kind: string): string | null {
  const idx = kind.indexOf(":");
  if (idx < 0) return null;
  const resource = kind.slice(idx + 1);
  if (!resource) return null;
  try {
    const managed = getManagedResource(resource);
    return typeof managed.model === "string" && managed.model.length > 0 ? managed.model : null;
  } catch {
    return null;
  }
}

/** Check whether any OTHER restorable job still holds recoverable rows that
 * overlap the supplied model+id set. Any overlap blocks completion. Fail-closed:
 * query errors propagate. */
async function findOverlappingRestorableJobs(
  resource: string,
  id: string,
  excludeIds: string[],
  backupRows: StoredGraphRow[],
): Promise<string[]> {
  const wanted = new Map<string, Set<string>>();
  const addWanted = (model: string, rowId: string) => {
    const mk = modelKey(model);
    let set = wanted.get(mk);
    if (!set) { set = new Set(); wanted.set(mk, set); }
    set.add(rowId);
  };
  for (const row of backupRows) {
    const rowId = row.data.id;
    if (typeof rowId === "string" && rowId.length > 0) addWanted(row.model, rowId);
  }
  // Always include the primary target so a plain (even unparseable) copy blocks.
  const fallbackModel = resolveModelFromKind(`DELETE_PREVIEW:${resource}`);
  if (fallbackModel && typeof id === "string" && id.length > 0) addWanted(fallbackModel, id);

  const rows = await prisma.dataMaintenanceJob.findMany({
    where: {
      // 任务扫描必须同时覆盖 DELETE_* 与 DEMO_DATASET_RESET / DEMO_USED_PREVIEW：
      // 它们都会写备份、持有同 Pet 的副本，都必须参与重叠判定。
      OR: [
        { kind: { startsWith: "DELETE_" } },
        { kind: { in: ["DEMO_DATASET_RESET", "DEMO_USED_PREVIEW"] } },
      ],
      status: { in: ["PREVIEW", "EXECUTED", "COMPLETED", "DONE", "RESTORED"] },
      NOT: { id: { in: excludeIds } },
    },
    select: { id: true, kind: true, status: true, backup: true, input: true },
    take: 1001,
  });
  if (rows.length > 1000) {
    throw new V5ApiError("PERMANENT_OVERLAP_SCAN_TOO_LARGE", "可恢复删除任务过多，请人工核算", 409);
  }
  const hits: string[] = [];
  for (const row of rows) {
    // PREVIEW/DEMO jobs with no executed backup may still carry input.graph rows.
    if (row.status === "PREVIEW" || row.kind.startsWith("DELETE_DEMO")) {
      // still scanned below; absence of rows simply yields no overlap
    }
    const refs = collectPendingRowRefs(row.kind, row.backup, row.input, []);
    let overlap = false;
    for (const ref of refs) {
      const set = wanted.get(modelKey(ref.model));
      if (set && set.has(ref.id)) { overlap = true; break; }
    }
    if (overlap) hits.push(row.id);
  }
  return hits;
}

/** Public preview. Never returns raw storage paths or backup rows. */
export async function previewPermanentDelete(
  actor: PermanentActor,
  resource: string,
  targetId: string,
  input: { jobId: string },
): Promise<PermanentDeletePreview> {
  const adminId = await requireSuperDb(actor);
  const managed = resolveManagedModel(resource);
  if (typeof targetId !== "string" || targetId.length === 0) {
    throw new V5ApiError("INVALID_TARGET", "目标记录标识无效", 400);
  }
  const jobId = typeof input?.jobId === "string" ? input.jobId.trim() : "";
  if (!jobId) throw new V5ApiError("INVALID_JOB_ID", "删除任务标识无效", 400);

  const job = await loadExecutedJob(prisma, adminId, resource, targetId, jobId);
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  let canPurge = true;

  if (job.status === "PURGED") {
    return {
      canPurge: false, jobId: job.id, recordedId: targetId, backupsToClear: 0, filesToDelete: 0,
      blockedReasons: ["该记录已彻底删除"], warnings: [],
    };
  }
  if (job.status === "RESTORED") {
    return {
      canPurge: false, jobId: job.id, recordedId: targetId, backupsToClear: 0, filesToDelete: 0,
      blockedReasons: ["该删除已被恢复，不能彻底删除"], warnings: [],
    };
  }

  // Ongoing PURGING: read the permanent task manifest to describe progress.
  if (job.status === "PURGING") {
    const bound = (job.input ?? null) as { purgeJobId?: unknown } | null;
    const purgeJobId = typeof bound?.purgeJobId === "string" ? bound.purgeJobId : null;
    if (!purgeJobId) {
      blockedReasons.push("缺少进行中的彻底清除任务，请先执行一次");
      canPurge = false;
    } else {
      const perm = await prisma.dataMaintenanceJob.findUnique({ where: { id: purgeJobId }, select: { input: true, status: true } });
      const manifest = (perm?.input as PermanentJobInput | null)?.manifest ?? null;
      if (!manifest) {
        blockedReasons.push("缺少进行中任务的清单，无法估算");
        canPurge = false;
      } else {
        warnings.push("存在未完成清除，重试将续作剩余文件");
        return {
          canPurge: true, jobId: job.id, recordedId: targetId,
          backupsToClear: (perm?.input as PermanentJobInput | null)?.backupsCleared ?? 0,
          filesToDelete: manifest.keyHashes.length,
          blockedReasons, warnings,
        };
      }
    }
  } else if (job.status !== "EXECUTED") {
    blockedReasons.push("删除任务未执行完成，无可彻底清除的备份");
    canPurge = false;
  }

  const backup = buildCanonicalBackup(job.backup as unknown, targetId, managed.model);
  if (!backup) {
    return {
      canPurge: false, jobId: job.id, recordedId: targetId, backupsToClear: 0, filesToDelete: 0,
      blockedReasons: [...blockedReasons, "缺少可核对的删除备份，不能彻底删除"], warnings,
    };
  }

  // Overlap: another restorable job holding the same rows => block.
  const overlaps = await findOverlappingRestorableJobs(resource, targetId, [job.id], backup.rows);
  if (overlaps.length > 0) {
    blockedReasons.push("存在其它可恢复删除任务持相同记录副本，请先处理其重叠记录");
    canPurge = false;
  }

  const existing = await targetStillExists(prisma, backup.rows);
  if (existing) {
    blockedReasons.push(`目标记录仍存在（${existing.model}），可能已被恢复`);
    canPurge = false;
  }

  const refs = collectStorageReferencesFromBackup(backup);
  const shared = await sharedReferencesFor([job.id]);
  let sharedRetained = 0;
  for (const ref of refs) if (shared.has(ref.key)) sharedRetained += 1;
  if (sharedRetained > 0) {
    blockedReasons.push("存在仍被其它记录引用的共享私有文件，不能彻底删除");
    canPurge = false;
    warnings.push("部分私有文件仍被其它记录引用，将保留");
  }

  return {
    canPurge,
    jobId: job.id,
    recordedId: targetId,
    backupsToClear: backup.rows.length + backup.detach.length,
    filesToDelete: refs.length - sharedRetained,
    blockedReasons,
    warnings,
  };
}

/** Claim phase: build manifest and mark source PURGING atomically. Runs under
 * the shared advisory lock and stores the manifest on a fresh PERMANENT_DELETE
 * job keyed by (actor, idempotencyKey). The source DELETE_PREVIEW job's backup /
 * graph / preview are cleared here so a crash never leaves a recoverable copy
 * visible to restore. */
async function claimPurge(
  adminId: string,
  managed: { model: string; key: string },
  targetId: string,
  sourceJobId: string,
  reason: string,
  canonical: string,
  idempotencyKey: string,
  manifest: DurableManifest,
  planned: number,
  sharedRetained: number,
  backupsCleared: number,
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await lockResource(tx, managed.key, targetId);
    await tx.$queryRaw`SELECT id FROM "DataMaintenanceJob" WHERE id = ${sourceJobId} FOR UPDATE`;
    const source = await tx.dataMaintenanceJob.findUnique({ where: { id: sourceJobId } });
    if (!source || source.createdByAdminId !== adminId || source.kind !== `DELETE_PREVIEW:${managed.key}`) {
      throw new V5ApiError("PERMANENT_JOB_INVALID", "删除任务不存在或不属于当前管理员", 404);
    }
    if (source.status === "PURGED") throw new V5ApiError("PERMANENT_STATE", "该记录已彻底删除", 409);
    if (source.status === "RESTORED") throw new V5ApiError("PERMANENT_STATE", "该删除已被恢复，不能彻底删除", 409);
    if (source.status !== "EXECUTED" && source.status !== "PURGING") {
      throw new V5ApiError("PERMANENT_STATE", "当前删除任务状态不允许彻底删除", 409);
    }

    // If the source is already PURGING, reuse the in-flight permanent job bound
    // to it instead of creating a second one. Re-verify the canonical hash.
    if (source.status === "PURGING") {
      const sourceBound = (source.input ?? null) as { purgeJobId?: unknown } | null;
      const purgeJobId = typeof sourceBound?.purgeJobId === "string" ? sourceBound.purgeJobId : null;
      if (!purgeJobId) throw new V5ApiError("PERMANENT_STATE", "进行中的清除任务缺失绑定", 409);
      const priorPerm = await tx.dataMaintenanceJob.findUnique({ where: { id: purgeJobId }, select: { id: true, input: true } });
      const priorBound = (priorPerm?.input ?? null) as PermanentJobInput | null;
      if (!priorPerm || !priorBound || priorBound.canonicalHash !== canonical) {
        throw new V5ApiError("PERMANENT_STATE", "进行中的清除任务与当前请求不一致", 409);
      }
      return priorPerm.id;
    }

    // Fresh claim: verify absence of ALL sourced rows inside the lock and
    // before creating the permanent job. The source backup is still intact
    // here, so we can rebuild it and confirm no row was resurrected.
    const freshBackup = buildCanonicalBackup(source.backup as unknown, targetId, managed.model);
    if (!freshBackup) {
      throw new V5ApiError("PERMANENT_JOB_INVALID", "缺少可核对的删除备份", 409);
    }
    const resurrected = await targetStillExists(tx, freshBackup.rows);
    if (resurrected) {
      throw new V5ApiError("PERMANENT_STATE", "目标记录仍存在，不能彻底删除", 409);
    }

    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey: `permanent:${adminId}:${idempotencyKey}` },
      select: { id: true, input: true, result: true },
    });
    if (existing) {
      const bound = existing.input as PermanentJobInput | null;
      if (!bound || bound.canonicalHash !== canonical) {
        throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      }
      return existing.id;
    }

    const manifestInput: DurableManifest = manifest;
    const perm = await tx.dataMaintenanceJob.create({
      data: {
        kind: `PERMANENT_DELETE:${managed.key}`,
        status: "RETRYABLE",
        createdByAdminId: adminId,
        requestKey: `permanent:${adminId}:${idempotencyKey}`,
        input: {
          resource: managed.key,
          id: targetId,
          sourceJobId,
          reason,
          canonicalHash: canonical,
          idempotencyKey,
          manifest: manifestInput,
          planned,
          sharedRetained,
          backupsCleared,
        } as unknown as Prisma.InputJsonValue,
        preview: {} as Prisma.InputJsonValue,
      },
    });

    await tx.dataMaintenanceJob.update({
      where: { id: sourceJobId },
      data: {
        status: "PURGING",
        backup: Prisma.JsonNull,
        preview: {} as Prisma.InputJsonValue,
        input: { id: targetId, scope: managed.key, purgeJobId: perm.id } as Prisma.InputJsonValue,
        result: { purged: false, purgeJobId: perm.id, manifestKeyCount: manifest.keys.length } as Prisma.InputJsonValue,
      },
    });
    return perm.id;
  });
}

/** Drive the actual file unlinks outside any transaction. Reuses the durable
 * manifest so a crash resumes with the same key. On any failure the permanent
 * job stays RETRYABLE and source stays PURGING. */
async function executeManifest(
  adminId: string,
  managed: { model: string; key: string },
  targetId: string,
  sourceJobId: string,
  permJobId: string,
): Promise<PurgeResultPublic> {
  // Shared scan excludes BOTH the source preview job and the permanent job.
  // Read-only and long, so it runs OUTSIDE the 30s transaction. Errors
  // propagate: we never silently treat a shared reference as retained/free.
  let shared: Set<string>;
  try {
    shared = await sharedReferencesFor([sourceJobId, permJobId]);
  } catch (error) {
    if (error instanceof V5ApiError) throw error;
    throw new V5ApiError("PERMANENT_SHARED_SCAN_FAILED", "无法核实共享文件引用，已保留可重试状态", 500);
  }

  let outcome: PurgeResultPublic;
  try {
    outcome = await prisma.$transaction(
      async (tx) => {
        await lockResource(tx, managed.key, targetId);
        await tx.$queryRaw`SELECT id FROM "DataMaintenanceJob" WHERE id = ${permJobId} FOR UPDATE`;

        // 事务内重新核实共享引用：共享扫描在事务外完成，期间可能有新引用写入，
        // 任何 shared key 必须在 unlink 之前统一 409，保持 PURGING+RETRYABLE。
        let lockedShared: Set<string>;
        try {
          lockedShared = await sharedReferencesFor([sourceJobId, permJobId]);
        } catch (scanError) {
          if (scanError instanceof V5ApiError) throw scanError;
          throw new V5ApiError("PERMANENT_SHARED_SCAN_FAILED", "无法核实共享文件引用，已保留可重试状态", 500);
        }
        shared = lockedShared;

        // DB is the single source of truth: ignore any caller-passed manifest.
        // The canonical hash was already validated by the outer entry point.
        const perm = await tx.dataMaintenanceJob.findUnique({ where: { id: permJobId } });
        if (!perm || perm.kind !== `PERMANENT_DELETE:${managed.key}` || perm.createdByAdminId !== adminId) {
          throw new V5ApiError("PERMANENT_JOB_INVALID", "彻底删除任务不存在或不属于当前管理员", 404);
        }
        const permBound = (perm.input ?? null) as PermanentJobInput | null;
        if (!permBound || permBound.sourceJobId !== sourceJobId || permBound.id !== targetId) {
          throw new V5ApiError("PERMANENT_JOB_INVALID", "彻底删除任务绑定不一致", 409);
        }
        if (perm.status === "DONE") {
          const stored = perm.result as PurgeResultPublic | null;
          if (stored && stored.purged) return stored;
          throw new V5ApiError("PERMANENT_STATE", "彻底删除任务已完成但结果缺失", 409);
        }
        if (perm.status !== "RETRYABLE" && perm.status !== "PURGING" && perm.status !== "EXECUTING") {
          throw new V5ApiError("PERMANENT_STATE", "当前彻底删除任务状态不允许执行", 409);
        }

        const source = await tx.dataMaintenanceJob.findUnique({ where: { id: sourceJobId } });
        if (!source || source.createdByAdminId !== adminId || source.kind !== `DELETE_PREVIEW:${managed.key}`) {
          throw new V5ApiError("PERMANENT_JOB_INVALID", "删除任务不存在或不属于当前管理员", 404);
        }
        if (source.status !== "PURGING") {
          throw new V5ApiError("PERMANENT_STATE", "删除任务不在进行中清除状态", 409);
        }
        const sourceBound = (source.input ?? null) as { id?: unknown; scope?: unknown; purgeJobId?: unknown } | null;
        if (!sourceBound || sourceBound.purgeJobId !== permJobId || sourceBound.id !== targetId) {
          throw new V5ApiError("PERMANENT_STATE", "进行中的清除任务绑定不一致", 409);
        }

        const manifest = permBound.manifest;
        if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.keys)) {
          throw new V5ApiError("PERMANENT_JOB_INVALID", "彻底删除任务清单缺失", 409);
        }
        const backupsCleared = permBound.backupsCleared;

        // 统一共享判定：任何仍被引用的 key 一律在 unlink 之前阻断。
        // 不允许“删掉一半才发现共享”，source 保持 PURGING，perm 保持 RETRYABLE。
        const sharedKeys = findSharedKeys(manifest, shared);
        if (sharedKeys.length > 0) {
          await tx.dataMaintenanceJob.update({
            where: { id: permJobId },
            data: {
              status: "RETRYABLE",
              result: {
                purged: false,
                jobId: permJobId,
                filesDeleted: 0,
                sharedRetained: sharedKeys.length,
                safeErrorCode: "PERMANENT_SHARED",
              } as Prisma.InputJsonValue,
            },
          });
          throw new V5ApiError(
            "PERMANENT_SHARED",
            "存在仍被其它记录引用的共享私有文件，不能彻底删除",
            409,
            { sharedPlanned: sharedKeys.length },
          );
        }

        // The source backup was already cleared during claim (status PURGING).
        // Verify the original primary record has not been resurrected instead.
        const resurrected = await targetStillExists(tx, [{ model: managed.model, data: { id: targetId } }]);
        if (resurrected) {
          throw new V5ApiError("PERMANENT_STATE", "目标记录仍存在，不能彻底删除", 409);
        }

        let filesDeleted = 0;
        let filesMissing = 0;
        let unsafe = 0;
        let sharedRetained = 0;
        let root: string | null = null;
        if (manifest.keys.length > 0) {
          root = resolveRoot();
          await assertSafeRoot(root);
        }

        const hashByKey = new Map<string, string | null>();
        for (const entry of manifest.keyHashes) hashByKey.set(entry.keyHash, entry.contentHash);

        const failed: { keyHash: string; errorCode: string }[] = [];

        for (const key of manifest.keys) {
          // 统一共享判定已在循环前完成；此处若仍有共享引用，视为状态不一致直接阻断。
          if (shared.has(key)) {
            sharedRetained += 1;
            throw new V5ApiError("PERMANENT_SHARED", "存在仍被其它记录引用的共享私有文件，不能彻底删除", 409, { sharedPlanned: sharedRetained });
          }
          if (!root) throw new V5ApiError("STORAGE_ROOT_MISSING", "私有存储未配置", 500);

          const keyHash = hashKey(key);
          const expectedHash = hashByKey.has(keyHash) ? hashByKey.get(keyHash) ?? null : null;
          const abs = path.join(root, ...key.split("/"));

          // Directory/parent checks: a missing parent means the file is gone.
          try {
            assertInsideRoot(root, abs);
            await assertSafeAncestors(root, abs);
          } catch (error) {
            if (error instanceof V5ApiError && error.code === "PATH_UNSAFE" && (error as { message?: string }).message?.includes("目录缺失")) {
              filesMissing += 1;
              continue;
            }
            if (error instanceof V5ApiError && error.code === "PATH_ESCAPE") {
              failed.push({ keyHash, errorCode: "PATH_ESCAPE" });
              continue;
            }
            throw error;
          }

          let stat;
          try {
            stat = await lstat(abs).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return null;
              throw new V5ApiError("PATH_UNSAFE", "无法读取私有文件", 500);
            });
          } catch (error) {
            // Permission error: fail, do not treat as missing.
            if (error instanceof V5ApiError) {
              failed.push({ keyHash, errorCode: "STAT_FAILED" });
              continue;
            }
            throw error;
          }

          if (!stat) { filesMissing += 1; continue; }
          if (stat.isSymbolicLink() || !stat.isFile()) {
            unsafe += 1;
            failed.push({ keyHash, errorCode: "UNSAFE_PATH" });
            continue;
          }

          // Content binding: a file whose bytes changed since the manifest was
          // built must NOT be silently unlinked (restore race).
          const currentHash = await contentHashOfFile(root, key);
          if (currentHash === null || expectedHash === null || currentHash !== expectedHash) {
            failed.push({ keyHash, errorCode: "CONTENT_CHANGED" });
            continue;
          }

          const result = await unlinkFile(root, key);
          if (result.status === "deleted") filesDeleted += 1;
          else if (result.status === "missing") filesMissing += 1;
          else if (result.status === "unsafe") { unsafe += 1; failed.push({ keyHash, errorCode: result.errorCode ?? "UNSAFE" }); }
          else failed.push({ keyHash, errorCode: result.errorCode ?? "UNLINK_FAILED" });
        }

        if (failed.length > 0) {
          // Keep the source PURGING and perm RETRYABLE; record only safe codes.
          await tx.dataMaintenanceJob.update({
            where: { id: permJobId },
            data: {
              status: "RETRYABLE",
              result: {
                purged: false,
                jobId: permJobId,
                filesDeleted,
                filesMissing,
                sharedRetained,
                unsafe,
                failedKeys: failed.length,
                lastFailedHashes: failed.map((f) => f.keyHash),
                safeErrorCode: failed[0].errorCode,
              } as Prisma.InputJsonValue,
            },
          });
          throw new V5ApiError("PERMANENT_PARTIAL", "部分文件删除失败，已保留可重试状态", 409, {
            failedKeys: failed.length,
            filesDeleted,
            sharedRetained,
          });
        }

        const publicResult: PurgeResultPublic = {
          purged: true,
          jobId: sourceJobId,
          filesDeleted,
          sharedRetained,
          backupsCleared,
          warnings: [
            sharedRetained > 0 ? "部分私有文件仍被其它记录共享，已保留" : null,
          ].filter((w): w is string => typeof w === "string"),
        };

        await tx.dataMaintenanceJob.update({
          where: { id: sourceJobId },
          data: {
            status: "PURGED",
            backup: Prisma.JsonNull,
            preview: Prisma.JsonNull,
            input: { id: targetId, scope: managed.key, purgeJobId: permJobId } as Prisma.InputJsonValue,
            result: publicResult as unknown as Prisma.InputJsonValue,
          },
        });

        await tx.dataMaintenanceJob.update({
          where: { id: permJobId },
          data: {
            status: "DONE",
            input: {
              resource: managed.key,
              id: targetId,
              sourceJobId,
              canonicalHash: permBound.canonicalHash,
              manifestHash: hashKeys(manifest.keys),
              counts: { filesDeleted, filesMissing, sharedRetained, unsafe, backupsCleared },
            } as Prisma.InputJsonValue,
            result: publicResult as unknown as Prisma.InputJsonValue,
          },
        });

        await recordAdminAction(
          {
            adminId,
            action: `DATA_PURGE:${managed.key}`,
            targetType: managed.key,
            targetId,
            detail: {
              sourceJobId,
              permJobId,
              filesDeleted,
              filesMissing,
              sharedRetained,
              backupsCleared,
            } as Prisma.InputJsonValue,
          },
          tx,
        );

        return publicResult;
      },
      { timeout: 30000 },
    );
  } catch (error) {
    if (error instanceof V5ApiError) throw error;
    throw new V5ApiError("PERMANENT_FAILED", "彻底删除执行失败，已保留可重试状态", 500);
  }

  // filesMissing is exposed as an optional extension for observability only.
  return outcome;
}

/** Public purge entry. Verifies actor+reason+confirmation+idempotency, then
 * claims and executes. Replay of the same key+payload returns the stored result. */
export async function purgeDeletedRecord(
  actor: PermanentActor,
  resource: string,
  targetId: string,
  input: PurgeInput,
): Promise<PurgeResultPublic> {
  const adminId = await requireSuperDb(actor);
  const managed = resolveManagedModel(resource);
  if (typeof targetId !== "string" || targetId.length === 0) {
    throw new V5ApiError("INVALID_TARGET", "目标记录标识无效", 400);
  }
  const jobId = typeof input?.jobId === "string" ? input.jobId.trim() : "";
  if (!jobId) throw new V5ApiError("INVALID_JOB_ID", "删除任务标识无效", 400);
  const reason = requireReason(input?.reason);
  const idempotencyKey = requireKey(input?.idempotencyKey);
  if (typeof input?.confirmation !== "string" || input.confirmation !== targetId) {
    throw new V5ApiError("CONFIRMATION_MISMATCH", "确认文字与记录 id 不完全一致", 400);
  }

  const canonical = canonicalPurgeHash({ resource: managed.key, targetId, jobId, reason, confirmation: input.confirmation });

  // Replay short-circuit (also lets a crashed previous attempt resume).
  const prior = await prisma.dataMaintenanceJob.findUnique({
    where: { requestKey: `permanent:${adminId}:${idempotencyKey}` },
    select: { id: true, input: true, result: true, status: true },
  });
  if (prior) {
    const bound = prior.input as PermanentJobInput | null;
    if (!bound || bound.canonicalHash !== canonical) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    }
    if (prior.status === "DONE") {
      const stored = prior.result as PurgeResultPublic | null;
      if (stored && stored.purged) return stored;
    }
    if ((bound.resource !== managed.key) || (bound.id !== targetId) || (bound.sourceJobId !== jobId)) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    }
    // Resume from the durable manifest (RETRYABLE/RUNNING).
    return executeManifest(
      adminId, managed, targetId, bound.sourceJobId, prior.id,
    );
  }

  // Fresh run: validate the source, target, refs, shared, overlap, then claim.
  const job = await loadExecutedJob(prisma, adminId, managed.key, targetId, jobId);
  if (job.status === "RESTORED") throw new V5ApiError("PERMANENT_STATE", "该删除已被恢复，不能彻底删除", 409);
  if (job.status !== "EXECUTED" && job.status !== "PURGING") {
    throw new V5ApiError("PERMANENT_STATE", "当前删除任务状态不允许彻底删除", 409);
  }

  // Outer PURGING: a different idempotency key cannot fabricate a fresh purge.
  // Read the original permanent job by binding, verify canonical, and continue
  // from ITS manifest (the source backup is already cleared).
  if (job.status === "PURGING") {
    const bound = (job.input ?? null) as { purgeJobId?: unknown } | null;
    const purgeJobId = typeof bound?.purgeJobId === "string" ? bound.purgeJobId : null;
    if (!purgeJobId) throw new V5ApiError("PERMANENT_STATE", "进行中的清除任务缺失绑定", 409);
    const perm = await prisma.dataMaintenanceJob.findUnique({ where: { id: purgeJobId }, select: { id: true, input: true, status: true, result: true } });
    const permBound = (perm?.input ?? null) as PermanentJobInput | null;
    if (!perm || !permBound) throw new V5ApiError("PERMANENT_STATE", "进行中的清除任务缺失清单", 409);
    if (permBound.canonicalHash !== canonical) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
    }
    if (perm.status === "DONE") {
      const stored = perm.result as PurgeResultPublic | null;
      if (stored && stored.purged) return stored;
      throw new V5ApiError("PERMANENT_STATE", "进行中的清除任务已完成但结果缺失", 409);
    }
    return executeManifest(
      adminId, managed, targetId, jobId, perm.id,
    );
  }

  const backup = buildCanonicalBackup(job.backup as unknown, targetId, managed.model);
  if (!backup) throw new V5ApiError("PERMANENT_JOB_INVALID", "缺少可核对的删除备份", 409);

  const overlaps = await findOverlappingRestorableJobs(managed.key, targetId, [jobId], backup.rows);
  if (overlaps.length > 0) {
    throw new V5ApiError("PERMANENT_OVERLAP", "存在其它任务持相同记录副本，不能声称完全清完", 409, { overlaps: overlaps.length });
  }

  const existing = await targetStillExists(prisma, backup.rows);
  if (existing) throw new V5ApiError("PERMANENT_STATE", "目标记录仍存在，不能彻底删除", 409);

  const root = resolveRoot();
  await assertSafeRoot(root);

  const refs = collectStorageReferencesFromBackup(backup);
  const keys = refs.map((r) => r.key);
  const manifest = await buildManifest(root, keys);

  // Shared scan: exclude source preview job; do NOT exclude the future perm job
  // (it doesn't exist yet). Live rows + other jobs contribute refs, so any
  // shared key blocks a fresh purge (it cannot be fully purged).
  const shared = await sharedReferencesFor([jobId]);
  const sharedPlanned = keys.filter((k) => shared.has(k)).length;
  const planned = keys.length;
  const backupsCleared = backup.rows.length + backup.detach.length;

  if (sharedPlanned > 0) {
    throw new V5ApiError("PERMANENT_SHARED", "存在仍被其它记录引用的共享私有文件，不能彻底删除", 409, { sharedPlanned });
  }

  const permJobId = await claimPurge(
    adminId, managed, targetId, jobId, reason, canonical, idempotencyKey,
    manifest, planned, sharedPlanned, backupsCleared,
  );

  return executeManifest(adminId, managed, targetId, jobId, permJobId);
}

/** Exposed only for tests that need to exercise path validation. */
export const __testing = { resolveRoot, assertSafeRoot, assertSafeAncestors, unlinkFile };
