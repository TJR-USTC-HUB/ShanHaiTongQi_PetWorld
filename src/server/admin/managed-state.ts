import { prisma } from "@/server/db";
import { Prisma } from "@prisma/client";

/**
 * Shared runtime access to ManagedRecordState. This module deliberately avoids
 * importing the auth guard or V5ApiError so it can be consumed by session,
 * address, pet and admin code without import cycles. Callers translate
 * ManagedStateError into their own error surfaces (V5ApiError, AuthError, etc.).
 */
export class ManagedStateError extends Error {
  constructor(
    public readonly code: ManagedStateCode,
    message: string,
    public readonly resource: string,
    public readonly recordId: string,
  ) {
    super(message);
    this.name = "ManagedStateError";
  }
}

export type ManagedStateCode =
  | "RECORD_ARCHIVED"
  | "RECORD_DISABLED"
  | "UNKNOWN_RUNTIME_RESOURCE";

export interface ManagedStateSnapshot {
  archivedAt: Date | null;
  disabledAt: Date | null;
  revision: number;
}

/** Only resources that have a real runtime gate are declared here. */
export type RuntimeResource =
  | "users"
  | "pets"
  | "addresses"
  | "providers"
  | "provider-applications"
  | "orders"
  | "contracts"
  | "knowledge-cards"
  | "pocket-twins"
  | "postcards"
  | "moments"
  | "voices"
  | "pocket-assets"
  | "conversations";

const RUNTIME_RESOURCES: readonly RuntimeResource[] = [
  "users",
  "pets",
  "addresses",
  "providers",
  "provider-applications",
  "orders",
  "contracts",
  "knowledge-cards",
  "pocket-twins",
  "postcards",
  "moments",
  "voices",
  "pocket-assets",
  "conversations",
];

function asRuntimeResource(resource: string): RuntimeResource {
  if ((RUNTIME_RESOURCES as readonly string[]).includes(resource)) return resource as RuntimeResource;
  throw new ManagedStateError("UNKNOWN_RUNTIME_RESOURCE", `资源 ${resource} 没有运行时状态门禁`, resource, "");
}

/** Minimal surface satisfied by both typeof prisma and Prisma.TransactionClient. */
type StateDb = {
  managedRecordState: {
    findMany(args: {
      where: { resource: string; recordId: { in: string[] } };
      select: { recordId: true; archivedAt: true; disabledAt: true; revision: true };
    }): Promise<Array<{ recordId: string; archivedAt: Date | null; disabledAt: Date | null; revision: number }>>;
    findUnique(args: {
      where: { resource_recordId: { resource: string; recordId: string } };
      select: { archivedAt: true; disabledAt: true; revision: true };
    }): Promise<{ archivedAt: Date | null; disabledAt: Date | null; revision: number } | null>;
  };
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
};

export function isStateDb(value: unknown): value is StateDb {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { managedRecordState?: unknown };
  return !!candidate.managedRecordState;
}

function emptySnapshot(): ManagedStateSnapshot {
  return { archivedAt: null, disabledAt: null, revision: 0 };
}

/**
 * Batch-load state for a set of record ids on one resource. Single query and no
 * per-row round trips so list endpoints stay fast after a state join.
 */
export async function loadStates(
  resource: RuntimeResource,
  ids: string[],
  db: StateDb = prisma as unknown as StateDb,
): Promise<Map<string, ManagedStateSnapshot>> {
  const out = new Map<string, ManagedStateSnapshot>();
  const target = asRuntimeResource(resource);
  const unique = Array.from(new Set(ids)).filter((id) => typeof id === "string" && id.length > 0);
  if (unique.length === 0) return out;
  const fetch = async (orm: StateDb) =>
    orm.managedRecordState.findMany({
      where: { resource: target, recordId: { in: unique } },
      select: { recordId: true, archivedAt: true, disabledAt: true, revision: true },
    });
  const orm = isStateDb(db) ? db : (prisma as unknown as StateDb);
  const rows = await fetch(orm);
  for (const row of rows) {
    out.set(row.recordId, {
      archivedAt: row.archivedAt,
      disabledAt: row.disabledAt,
      revision: row.revision,
    });
  }
  return out;
}

/**
 * Return only the ids that are neither archived nor disabled. Convenience for
 * `where: { id: { notIn: archivedIds } }` style list filters.
 */
export async function filterActiveIds(
  resource: RuntimeResource,
  ids: string[],
  db: StateDb = prisma as unknown as StateDb,
): Promise<{ activeIds: string[]; archivedIds: string[]; disabledIds: string[] }> {
  const states = await loadStates(resource, ids, db);
  const activeIds: string[] = [];
  const archivedIds: string[] = [];
  const disabledIds: string[] = [];
  for (const id of Array.from(new Set(ids))) {
    const state = states.get(id);
    if (!state) {
      activeIds.push(id);
      continue;
    }
    if (state.archivedAt) archivedIds.push(id);
    else if (state.disabledAt) disabledIds.push(id);
    else activeIds.push(id);
  }
  return { activeIds, archivedIds, disabledIds };
}

/**
 * Batch-partition a list of records by their ManagedRecordState. Records without
 * a state row are considered active. Used by list endpoints (pocketState) to
 * drop archived/disabled objects while preserving caller ordering.
 */
export async function partitionActive<T extends { id: string }>(
  resource: RuntimeResource,
  items: T[],
  db: StateDb = prisma as unknown as StateDb,
): Promise<{ active: T[]; excluded: T[] }> {
  const ids = items.map((item) => item.id);
  const { activeIds } = await filterActiveIds(resource, ids, db);
  const activeSet = new Set(activeIds);
  const active: T[] = [];
  const excluded: T[] = [];
  for (const item of items) {
    if (activeSet.has(item.id)) active.push(item);
    else excluded.push(item);
  }
  return { active, excluded };
}

/** True when a record has a live ManagedRecordState row that is neither archived nor disabled. */
export function snapshotIsActive(state: ManagedStateSnapshot | undefined | null): boolean {
  if (!state) return true;
  return !state.archivedAt && !state.disabledAt;
}

/** Read one record's state without throwing. Returns empty snapshot for records never touched. */
export async function readState(
  resource: RuntimeResource,
  recordId: string,
  db: StateDb = prisma as unknown as StateDb,
): Promise<ManagedStateSnapshot> {
  const target = asRuntimeResource(resource);
  const orm = isStateDb(db) ? db : (prisma as unknown as StateDb);
  const row = await orm.managedRecordState.findUnique({
    where: { resource_recordId: { resource: target, recordId } },
    select: { archivedAt: true, disabledAt: true, revision: true },
  });
  if (!row) return emptySnapshot();
  return { archivedAt: row.archivedAt, disabledAt: row.disabledAt, revision: row.revision };
}

/**
 * Throw ManagedStateError if the record is archived or disabled. `options.allowArchived`
 * is used by historical reads (order detail, past order owner display) that must keep
 * resolving an archived owner/pet. `options.allowDisabled` is only supplied where
 * runtime access is intentionally unaffected (none in this change set).
 */
export async function assertRuntimeAvailable(
  resource: RuntimeResource,
  recordId: string,
  options: { allowArchived?: boolean; allowDisabled?: boolean } = {},
  db: StateDb = prisma as unknown as StateDb,
): Promise<ManagedStateSnapshot> {
  const state = await readState(resource, recordId, db);
  if (!options.allowArchived && state.archivedAt) {
    throw new ManagedStateError("RECORD_ARCHIVED", "记录已归档，不可执行该操作", resource, recordId);
  }
  if (!options.allowDisabled && state.disabledAt) {
    throw new ManagedStateError("RECORD_DISABLED", "记录已被禁用，不可执行该操作", resource, recordId);
  }
  return state;
}

/**
 * Global runtime availability check reading directly from the DB. Read paths that
 * cannot inject a transaction (session lookup, API GET) call this; it does not
 * mutate state and is consistent because ManagedRecordState updates are written
 * inside admin transactions that acquire the same row lock admin state updates use.
 */
export async function isRecordActive(resource: RuntimeResource, recordId: string): Promise<boolean> {
  const state = await readState(resource, recordId);
  return !state.archivedAt && !state.disabledAt;
}

/**
 * Serialize a state update against an order's own lock key to ensure later state
 * changes (archive default address, archive owner) observe a consistent snapshot.
 * Uses pg advisory lock so it never blocks unrelated rows.
 */
export async function lockStateKey(tx: Prisma.TransactionClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** Ensure the address owner row holds an exclusive lock while mutating default addresses. */
export async function lockAddressOwner(tx: Prisma.TransactionClient, ownerId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "public"."User" WHERE "id" = ${ownerId} FOR UPDATE`;
  if (rows.length === 0) throw new ManagedStateError("UNKNOWN_RUNTIME_RESOURCE", "地址归属用户不存在", "addresses", ownerId);
}
