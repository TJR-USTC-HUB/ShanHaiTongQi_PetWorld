import { createHash } from "node:crypto";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";

/**
 * Read-only private storage inventory helpers.
 *
 * `collectStorageReferences` walks the Prisma DMMF (not a hard-coded list) so
 * future storage columns are picked up automatically, then pages every model
 * with a stable ordering and recursively harvests string values that look like
 * normalized, storage-relative object keys.
 *
 * `scanStorageFiles` enumerates a private storage root without following any
 * symlinks or escaping the root, and returns SHA-256 hashed candidates. It never
 * deletes, moves or mutates files; mutation is a caller decision made later from
 * `minAgeMs` plus the reference set.
 */

export const MIN_SAFE_MUTATION_AGE_MS = 24 * 60 * 60 * 1000;
const QUARANTINE_DIR = ".maintenance-quarantine";
const DEFAULT_PAGE_SIZE = 500;
const MAX_KEY_LENGTH = 1024;
const HASH_CHUNK_BYTES = 1024 * 1024;

const SCALAR_KEY_PATTERN = /storageKey|ObjectKey/i;
const SCALAR_KEY_HINTS = new Set([
  "Media.storageKey",
  "ProviderDocument.storageKey",
  "EvidenceV13.originalObjectKey",
  "EvidenceV13.previewObjectKey",
  "PetPocketAsset.storageKey",
]);

type Delegate = {
  findMany: (args: unknown) => Promise<unknown[]>;
  count: (args?: unknown) => Promise<number>;
};

type ModelInfo = {
  name: string;
  delegate: Delegate | undefined;
  keyFields: string[];
  hasCursorId: boolean;
  clientSelector: "prisma" | null;
};

interface ScalarFieldInfo {
  modelName: string;
  fieldName: string;
}

type PrismaLike = { [key: string]: unknown };

/** Options for reference collection. Currently the maintenance-job exclusion is opt-in. */
export interface CollectStorageReferencesOptions {
  /**
   * DataMaintenanceJob ids whose stored backup/input/result JSON is ignored.
   * Only rows of the DataMaintenanceJob model are filtered; every other model
   * (and every other job) still contributes references.
   */
  excludeMaintenanceJobIds?: string[];
}

/** Normalize a candidate key into slash form; returns null when it cannot be a relative storage key. */
export function normalizeStorageKeyCandidate(value: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_KEY_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const slashed = trimmed.replace(/\\/g, "/");
  if (slashed.startsWith("/")) return null;
  if (/^[a-zA-Z]:\//.test(slashed)) return null;
  if (slashed.includes("://")) return null;
  const normalized = path.posix.normalize(slashed);
  if (!normalized || normalized === "." || normalized === "..") return null;
  if (normalized.startsWith("../") || normalized.includes("/../")) return null;
  if (normalized.endsWith("/")) return null;
  if (normalized.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  return normalized;
}

function harvestString(value: string, into: Set<string>): void {
  const normalized = normalizeStorageKeyCandidate(value);
  if (normalized) into.add(normalized);
}

function harvestValue(value: unknown, into: Set<string>, depth: number): void {
  if (depth > 128) throw new Error("STORAGE_REFERENCE_DEPTH_EXCEEDED");
  if (typeof value === "string") {
    harvestString(value, into);
    return;
  }
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) harvestValue(item, into, depth + 1);
    return;
  }
  if (typeof value === "object") {
    if (value instanceof Date) return;
    if (value instanceof Prisma.Decimal) return;
    if (Buffer.isBuffer(value)) return;
    if (value instanceof Uint8Array) return;

    for (const nested of Object.values(value as Record<string, unknown>)) {
      harvestValue(nested, into, depth + 1);
    }
  }
}

function buildModelInfos(client: PrismaLike): ModelInfo[] {
  const infos: ModelInfo[] = [];
  for (const model of Prisma.dmmf.datamodel.models) {
    const delegateName = model.name.charAt(0).toLowerCase() + model.name.slice(1);
    const candidate = client[delegateName];
    const delegate = candidate && typeof candidate === "object" && "findMany" in candidate ? (candidate as Delegate) : undefined;
    const pkFields = [...(model.primaryKey?.fields ?? model.fields.filter((f) => f.isId).map((f) => f.name))];
    const keyFields = pkFields.length > 0 ? pkFields : ["id"].filter((id) => model.fields.some((f) => f.name === id));
    const hasCursorId = model.fields.some((f) => f.name === "id" && (f.isId || f.isUnique));
    const clientSelector: ModelInfo["clientSelector"] = delegate ? "prisma" : null;
    if (delegate && keyFields.length > 0) {
      infos.push({ name: model.name, delegate, keyFields, hasCursorId, clientSelector });
    }
  }
  return infos;
}

function scalarFieldsToInspect(): ScalarFieldInfo[] {
  const out: ScalarFieldInfo[] = [];
  for (const model of Prisma.dmmf.datamodel.models) {
    for (const field of model.fields) {
      if (field.kind !== "scalar") continue;
      if (field.type !== "String") continue;
      const dotted = `${model.name}.${field.name}`;
      if (SCALAR_KEY_HINTS.has(dotted) || SCALAR_KEY_PATTERN.test(field.name)) {
        out.push({ modelName: model.name, fieldName: field.name });
      }
    }
  }
  return out;
}

function jsonFieldsByModel(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const model of Prisma.dmmf.datamodel.models) {
    const names = model.fields
      .filter((f) => f.kind === "scalar" && f.type === "Json")
      .map((f) => f.name);
    if (names.length > 0) map.set(model.name, names);
  }
  return map;
}

interface PageQuery {
  take: number;
  cursor?: { id: string };
  skip?: number;
  where?: Record<string, unknown>;
  orderBy: Record<string, "asc">;
}

async function pageThrough(
  delegate: Delegate,
  keyFields: string[],
  hasCursorId: boolean,
  pageSize: number,
  where: Record<string, unknown> | undefined,
  onRow: (row: Record<string, unknown>) => void,
): Promise<void> {
  if (hasCursorId) {
    let cursor: string | null = null;
    for (;;) {
      const query: PageQuery = { take: pageSize, orderBy: { id: "asc" } };
      if (where) query.where = where;
      if (cursor) {
        query.cursor = { id: cursor };
        query.skip = 1;
      }
      const rows = (await delegate.findMany(query as unknown)) as Record<string, unknown>[];
      if (rows.length === 0) break;
      for (const row of rows) onRow(row);
      if (rows.length < pageSize) break;
      const last = rows[rows.length - 1];
      const nextCursor = last && typeof last.id === "string" ? (last.id as string) : null;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }
    return;
  }
  const orderBy: Record<string, "asc"> = {};
  for (const field of keyFields) orderBy[field] = "asc";
  let skip = 0;
  for (;;) {
    const args: Record<string, unknown> = { take: pageSize, skip, orderBy };
    if (where) args.where = where;
    const rows = (await delegate.findMany(args as unknown)) as Record<string, unknown>[];
    if (rows.length === 0) break;
    for (const row of rows) onRow(row);
    if (rows.length < pageSize) break;
    skip += pageSize;
  }
}

function selectProjectionFor(modelName: string, scalarNames: string[], jsonNames: string[], keyFields: string[], hasCursorId: boolean): Record<string, true> {
  const projection: Record<string, true> = {};
  for (const f of scalarNames) projection[f] = true;
  for (const f of jsonNames) projection[f] = true;
  if (hasCursorId) projection.id = true;
  else for (const k of keyFields) projection[k] = true;
  void modelName;
  return projection;
}

/**
 * Collect normalized storage-relative keys referenced anywhere the schema
 * stores them: dedicated scalar key columns plus arbitrary JSON columns
 * (including private maintenance backup/metadata payloads). Read-only.
 *
 * `options.excludeMaintenanceJobIds` narrows ONLY the DataMaintenanceJob model
 * via its `id` field, so a job preview can ignore its own backup when scanning
 * for orphans while still treating every other job backup as a reference.
 */
export async function collectStorageReferences(
  db: typeof prisma | Prisma.TransactionClient = prisma,
  options?: CollectStorageReferencesOptions,
): Promise<Set<string>> {
  const references = new Set<string>();
  const scalarFields = scalarFieldsToInspect();
  const jsonByModel = jsonFieldsByModel();
  const modelInfos = buildModelInfos(db as unknown as PrismaLike);
  const scalarFieldsByModel = new Map<string, string[]>();
  for (const field of scalarFields) {
    const list = scalarFieldsByModel.get(field.modelName) ?? [];
    list.push(field.fieldName);
    scalarFieldsByModel.set(field.modelName, list);
  }

  const excludedIds = Array.from(new Set((options?.excludeMaintenanceJobIds ?? []).filter((id) => typeof id === "string" && id.length > 0)));

  for (const info of modelInfos) {
    if (!info.delegate) continue;
    const scalarNames = scalarFieldsByModel.get(info.name) ?? [];
    const jsonNames = jsonByModel.get(info.name) ?? [];
    if (scalarNames.length === 0 && jsonNames.length === 0) continue;

    const projection = selectProjectionFor(info.name, scalarNames, jsonNames, info.keyFields, info.hasCursorId);
    const selection = Object.keys(projection).length > 0 ? projection : undefined;

    const delegate: Delegate = {
      findMany: (args: unknown) => {
        const base = (args && typeof args === "object" ? (args as Record<string, unknown>) : {}) as Record<string, unknown>;
        const withSelect = selection ? { ...base, select: selection } : base;
        return info.delegate!.findMany(withSelect);
      },
      count: (args?: unknown) => info.delegate!.count(args),
    };

    // Exclude ONLY DataMaintenanceJob rows carrying an excluded id. If a job id
    // is supplied but the model lacks a string `id` scalar, skip the exclusion
    // (safer to over-count references than to drop them).
    const hasStringIdField = info.name === "DataMaintenanceJob" && Prisma.dmmf.datamodel.models
      .find((m) => m.name === "DataMaintenanceJob")
      ?.fields.some((f) => f.name === "id" && f.kind === "scalar" && f.type === "String");
    const where: Record<string, unknown> | undefined = excludedIds.length > 0 && hasStringIdField
      ? { NOT: { id: { in: excludedIds } } }
      : undefined;

    await pageThrough(delegate, info.keyFields, info.hasCursorId, DEFAULT_PAGE_SIZE, where, (row) => {
      for (const field of scalarNames) {
        const value = row[field];
        if (typeof value === "string") harvestString(value, references);
      }
      for (const field of jsonNames) {
        harvestValue(row[field], references, 0);
      }
    });
  }

  return references;
}

export interface StorageCandidate {
  key: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
}

export interface ScanStorageOptions {
  /** Minimum file age in milliseconds. 0 is accepted for tests; callers that will mutate must use >=24h. */
  minAgeMs: number;
  /** Maximum files to enumerate; exceeding the cap marks `complete: false`. */
  maxFiles?: number;
}

export interface ScanStorageResult {
  candidates: StorageCandidate[];
  kept: { referenced: number; recent: number; unsafe: number };
  complete: boolean;
  scanned: number;
}

class UnsafeRootError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeRootError";
  }
}

function isPathInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const withSep = root.endsWith(path.sep) ? root : root + path.sep;
  return candidate.startsWith(withSep);
}

async function hashFile(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  const handle = await open(filePath, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(HASH_CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return { sha256: hash.digest("hex"), sizeBytes: total };
  } finally {
    await handle.close();
  }
}

interface WalkState {
  root: string;
  rootReal: string;
  keys: string[];
  unsafe: number;
  cap: number;
  exceeded: boolean;
}

async function walkDirectory(dirAbs: string, relativePrefix: string, state: WalkState): Promise<void> {
  if (state.exceeded) return;
  let entries;
  try {
    entries = await readdir(dirAbs, { withFileTypes: true });
  } catch (error) {
    // Errors must surface: do not silently treat an unreadable directory as empty.
    throw error;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const name = entry.name.toString();
    if (!relativePrefix && name === QUARANTINE_DIR) continue;
    if (relativePrefix === "" && name === QUARANTINE_DIR) continue;
    const childAbs = path.join(dirAbs, name);
    const childRel = relativePrefix ? `${relativePrefix}/${name}` : name;

    // Entry-level symlinks are checked via lstat and never traversed.
    let info;
    try {
      info = await lstat(childAbs);
    } catch (error) {
      throw error;
    }
    if (info.isSymbolicLink()) {
      state.unsafe += 1;
      continue;
    }
    if (info.isDirectory()) {
      if (state.exceeded) return;
      await walkDirectory(childAbs, childRel, state);
      continue;
    }
    if (!info.isFile()) {
      state.unsafe += 1;
      continue;
    }
    // Refuse files whose real path diverges from the walked path (e.g. bind mounts).
    let real: string;
    try {
      real = await realpath(childAbs);
    } catch (error) {
      throw error;
    }
    if (!isPathInside(state.rootReal, real)) {
      state.unsafe += 1;
      continue;
    }
    if (!isPathInside(state.root, childAbs)) {
      state.unsafe += 1;
      continue;
    }
    if (state.keys.length >= state.cap) {
      state.exceeded = true;
      return;
    }
    state.keys.push(childRel);
  }
}

/**
 * Enumerate the private storage root and return hashed files old enough to be
 * considered for pruning. Never deletes, never follows symlinks or junctions,
 * never escapes the root, and surfaces I/O errors rather than treating them as
 * empty. Keys excluded: any path under `.maintenance-quarantine`.
 */
export async function scanStorageFiles(
  root: string,
  references: Set<string>,
  options: ScanStorageOptions,
): Promise<ScanStorageResult> {
  if (!root || typeof root !== "string") throw new UnsafeRootError("STORAGE_ROOT_REQUIRED");
  const minAgeMs = options.minAgeMs;
  if (!Number.isFinite(minAgeMs) || minAgeMs < 0) throw new TypeError("minAgeMs must be a non-negative number");
  const cap = options.maxFiles ?? 100_000;
  if (!Number.isFinite(cap) || cap <= 0) throw new TypeError("maxFiles must be a positive number");

  const rootAbs = path.resolve(root);
  const rootStat = await lstat(rootAbs);
  if (rootStat.isSymbolicLink()) throw new UnsafeRootError("STORAGE_ROOT_IS_SYMLINK");
  if (!rootStat.isDirectory()) throw new UnsafeRootError("STORAGE_ROOT_NOT_DIRECTORY");
  const rootReal = await realpath(rootAbs);

  const state: WalkState = { root: rootAbs, rootReal, keys: [], unsafe: 0, cap, exceeded: false };
  await walkDirectory(rootAbs, "", state);

  const now = Date.now();
  const candidates: StorageCandidate[] = [];
  const kept = { referenced: 0, recent: 0, unsafe: state.unsafe };

  for (const relative of state.keys) {
    const normalized = normalizeStorageKeyCandidate(relative);
    if (!normalized) {
      kept.unsafe += 1;
      continue;
    }
    if (references.has(normalized)) {
      kept.referenced += 1;
      continue;
    }
    const abs = path.join(rootAbs, relative);
    if (!isPathInside(rootAbs, abs)) {
      kept.unsafe += 1;
      continue;
    }
    const before = await lstat(abs);
    if (before.isSymbolicLink() || !before.isFile()) {
      kept.unsafe += 1;
      continue;
    }
    const ageMs = now - before.mtimeMs;
    if (ageMs < minAgeMs) {
      kept.recent += 1;
      continue;
    }
    const digest = await hashFile(abs);
    const after = await lstat(abs);
    if (after.isSymbolicLink() || !after.isFile()) {
      kept.unsafe += 1;
      continue;
    }
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      // File changed during hashing: reject rather than risk acting on stale bytes.
      kept.unsafe += 1;
      continue;
    }
    candidates.push({
      key: normalized,
      sizeBytes: digest.sizeBytes,
      mtimeMs: before.mtimeMs,
      sha256: digest.sha256,
    });
  }

  return {
    candidates,
    kept,
    complete: !state.exceeded,
    scanned: state.keys.length,
  };
}
