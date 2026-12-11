import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { getManagedResource } from "@/server/admin/data-catalog";
import { AdminRole } from "@prisma/client";

/**
 * Backend discovery of recoverable maintenance receipts.
 *
 * Browser storage is untrusted and ephemeral, so a SUPER admin losing their
 * tab must still be able to find deletable-deleted rows and dataset resets that
 * can be restored. This module only ever re-emits opaque receipt identifiers;
 * the raw backup / input / preview / result JSON stays inside
 * DataMaintenanceJob and is never returned to the client.
 */

export interface MaintenanceActor {
  id: string;
  role: string;
}

export interface MaintenanceReceiptQuery {
  /** Catalog key for DELETE receipts (e.g. `users`, `pets`). */
  resource?: string;
  /** Demo dataset id for DEMO_RESET receipts. */
  datasetId?: string;
  /** Bounded 1..100, default 30. */
  limit?: number;
}

export type MaintenanceReceipt =
  | {
      kind: "DELETE";
      resource: string;
      recordId: string;
      jobId: string;
      createdAt: string;
      revision: null;
      /** True when the delete job is still PURGING (cleanup in progress); a new purge attempt may be retried. */
      purgePending?: boolean;
    }
  | {
      kind: "DEMO_RESET";
      datasetId: string;
      jobId: string;
      revision: number;
      createdAt: string;
    };

export interface MaintenanceReceiptList {
  receipts: MaintenanceReceipt[];
}

const DELETE_PREFIX = "DELETE_PREVIEW:";
const RESET_KIND = "DEMO_DATASET_RESET";
const RESTORE_KIND = "DEMO_DATASET_RESTORE";
const DEFAULT_LIMIT = 30;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

function clampLimit(input: number | undefined): number {
  if (typeof input !== "number" || !Number.isFinite(input)) return DEFAULT_LIMIT;
  const rounded = Math.floor(input);
  if (rounded < MIN_LIMIT) return MIN_LIMIT;
  if (rounded > MAX_LIMIT) return MAX_LIMIT;
  return rounded;
}

/** Re-read the caller from the database; role claim in the token is not trusted. */
async function requireSuperFromDb(actor: MaintenanceActor): Promise<string> {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  const admin = await prisma.adminAccount.findUnique({
    where: { id: actor.id },
    select: { role: true, status: true },
  });
  if (!admin || admin.role !== AdminRole.SUPER || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return actor.id;
}

function resolveCatalogKey(resource: string | undefined): string | null {
  if (!resource) return null;
  const trimmed = resource.trim();
  if (trimmed.length === 0) return null;
  // Reject unknown catalog keys early; getManagedResource throws for them.
  try {
    return getManagedResource(trimmed).key;
  } catch {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "未知资源类型", 400);
  }
}

interface DeleteJobRow {
  id: string;
  kind: string;
  status?: string;
  createdAt: Date;
  input: unknown;
  result: unknown;
}

function readDeleteReceipt(job: DeleteJobRow): MaintenanceReceipt | null {
  const catalogKey = job.kind.slice(DELETE_PREFIX.length);
  if (catalogKey.length === 0) return null;
  const input = job.input as { id?: unknown } | null;
  const recordId = input && typeof input.id === "string" ? input.id : null;
  if (!recordId) return null;
  return {
    kind: "DELETE",
    resource: catalogKey,
    recordId,
    jobId: job.id,
    createdAt: job.createdAt.toISOString(),
    revision: null,
    ...(job.status === "PURGING" ? { purgePending: true } : {}),
  };
}

interface ResetJobRow {
  id: string;
  createdAt: Date;
  expiresAt: Date | null;
  input: unknown;
  result: unknown;
}

function readResetReceipt(job: ResetJobRow): Extract<MaintenanceReceipt, { kind: "DEMO_RESET" }> | null {
  const input = job.input as { datasetId?: unknown } | null;
  const result = job.result as { datasetId?: unknown; revision?: unknown } | null;
  const inputDatasetId = input && typeof input.datasetId === "string" ? input.datasetId : null;
  const resultDatasetId = result && typeof result.datasetId === "string" ? result.datasetId : null;
  const revision = result && typeof result.revision === "number" ? result.revision : null;
  if (!inputDatasetId || !resultDatasetId || revision === null) return null;
  if (inputDatasetId !== resultDatasetId) return null;
  return {
    kind: "DEMO_RESET",
    datasetId: resultDatasetId,
    jobId: job.id,
    revision,
    createdAt: job.createdAt.toISOString(),
  };
}

/**
 * A reset receipt is only valid while the dataset revision still equals the
 * revision the reset produced, the 24h window has not lapsed, and no
 * COMPLETED DEMO_DATASET_RESTORE consumed the same jobId.
 */
async function collectResetReceipts(
  adminId: string,
  datasetId: string | undefined,
  limit: number,
): Promise<MaintenanceReceipt[]> {
  const jobs = await prisma.dataMaintenanceJob.findMany({
    where: {
      kind: RESET_KIND,
      status: "COMPLETED",
      createdByAdminId: adminId,
      expiresAt: { gt: new Date() },
      ...(datasetId
        ? { input: { path: ["datasetId"], equals: datasetId } }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, createdAt: true, expiresAt: true, input: true, result: true },
  });
  if (jobs.length === 0) return [];

  const receipts: Extract<MaintenanceReceipt, { kind: "DEMO_RESET" }>[] = [];
  const seenDataset = new Set<string>();
  for (const job of jobs) {
    const receipt = readResetReceipt(job);
    if (!receipt) continue;
    if (seenDataset.has(receipt.datasetId)) continue;
    seenDataset.add(receipt.datasetId);
    receipts.push(receipt);
  }
  if (receipts.length === 0) return [];

  // Load each dataset's current revision and the ids already restored.
  const datasetIds = receipts.map((r) => (r.kind === "DEMO_RESET" ? r.datasetId : ""));
  const [datasets, restoredJobs] = await Promise.all([
    prisma.demoDataSet.findMany({
      where: { id: { in: datasetIds }, createdByAdminId: adminId },
      select: { id: true, revision: true },
    }),
    prisma.dataMaintenanceJob.findMany({
      where: {
        kind: RESTORE_KIND,
        status: "COMPLETED",
        createdByAdminId: adminId,
        OR: receipts.map((r) => ({ input: { path: ["jobId"], equals: r.jobId } })),
      },
      select: { input: true },
    }),
  ]);

  const currentRevision = new Map<string, number>();
  for (const ds of datasets) currentRevision.set(ds.id, ds.revision);

  const consumed = new Set<string>();
  for (const restored of restoredJobs) {
    const input = restored.input as { jobId?: unknown } | null;
    if (input && typeof input.jobId === "string") consumed.add(input.jobId);
  }

  const out: MaintenanceReceipt[] = [];
  for (const receipt of receipts) {
    if (receipt.kind !== "DEMO_RESET") continue;
    if (consumed.has(receipt.jobId)) continue;
    const liveRevision = currentRevision.get(receipt.datasetId);
    if (liveRevision === undefined) continue;
    if (liveRevision !== receipt.revision) continue;
    out.push(receipt);
  }
  return out;
}

/**
 * List SUPER-scoped maintenance receipts the caller can still act on.
 * Only opaque job ids + identifiers are returned; private JSON is excluded.
 */
export async function listMaintenanceReceipts(
  actor: MaintenanceActor,
  query: MaintenanceReceiptQuery,
): Promise<MaintenanceReceiptList> {
  const adminId = await requireSuperFromDb(actor);
  const limit = clampLimit(query.limit);

  const catalogKey = resolveCatalogKey(query.resource);
  const datasetId = query.datasetId && query.datasetId.trim().length > 0 ? query.datasetId.trim() : undefined;

  const receipts: MaintenanceReceipt[] = [];

  // Generic deletion receipts: EXECUTED and PURGING DELETE_PREVIEW:<catalogKey> jobs.
  if (!datasetId) {
    const deleteKindCond: Record<string, unknown> = {};
    if (catalogKey) {
      deleteKindCond.kind = `${DELETE_PREFIX}${catalogKey}`;
    } else {
      deleteKindCond.kind = { startsWith: DELETE_PREFIX };
    }
    const deleteJobs = await prisma.dataMaintenanceJob.findMany({
      where: {
        ...deleteKindCond,
        status: { in: ["EXECUTED", "PURGING"] },
        createdByAdminId: adminId,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, kind: true, status: true, createdAt: true, input: true, result: true },
    });
    for (const job of deleteJobs) {
      const receipt = readDeleteReceipt(job);
      if (receipt) receipts.push(receipt);
    }
  }

  // Demo dataset reset receipts (respect resource filter: only when no catalog key).
  if (!catalogKey) {
    const remaining = limit - receipts.length;
    if (remaining > 0) {
      const resetReceipts = await collectResetReceipts(adminId, datasetId, remaining);
      receipts.push(...resetReceipts);
    }
  }

  return { receipts: receipts.slice(0, limit) };
}
