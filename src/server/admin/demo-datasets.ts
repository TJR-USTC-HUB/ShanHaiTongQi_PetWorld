import { collectOwnedGraph, deleteOwnedGraph, restoreOwnedRows, type OwnedGraph } from "./demo-cleanup-scope";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  AdminRole,
  ComplaintPartyRole,
  ComplaintStatus,
  FulfillmentStateV13,
  IssueStatusV13,
  OrderSource,
  OrderStatusV13,
  Prisma,
  ProviderStatus,
  ProviderType,
  ReportStatusV13,
  TaskStatusV13,
  BillingStateV13,
} from "@prisma/client";
import { prisma } from "@/server/db";
import type { AdminIdentity } from "@/server/admin/auth";
import { AdminAuthError } from "@/server/admin/auth";
import { recordAdminAction } from "@/server/admin/audit";

export const DEMO_SCENARIOS = {
  EMPTY: "空白账号：无宠物与订单",
  PROVIDER_PENDING: "等待宠托师接单",
  IN_PROGRESS: "服务进行中（含待补证工单）",
  NEEDS_RESUBMISSION: "证据不足，需重新提交",
  VERIFIED: "证据已核验（样例规则，非真实视觉模型）",
  ACCEPTANCE_PENDING: "服务提交，等待主人验收",
  COMPLETED: "已完成：报告验收通过且模拟余额已扣款",
  CANCELLED: "已取消订单",
  AFTERSALES: "售后投诉：已付款订单发起投诉",
} as const;

export type DemoScenario = keyof typeof DEMO_SCENARIOS;
export const DEMO_SCENARIO_KEYS = Object.keys(DEMO_SCENARIOS) as DemoScenario[];

const FIXTURE_SUFFIX = "SAMPLE_SCENARIO_CREATED";
const SAMPLE_DISTRICT = "海淀区";
const SAMPLE_CITY = "北京市";
const SAMPLE_START_BALANCE = 50000;
const SAMPLE_ORDER_PRICE = 4500;
const RESET_JOB_KIND = "DEMO_DATASET_RESET";
const RESTORE_JOB_KIND = "DEMO_DATASET_RESTORE";

const SAMPLE_ASSET_DIR = path.resolve(process.cwd(), "public", "mobile-v2", "assets", "demo-nainiu");
const SAMPLE_ASSET_FILENAME = "nainiu-real-eat.jpg";
const SAMPLE_PHOTO_MIME = "image/jpeg";
const SAMPLE_WATERMARK = "SAMPLE演示";

function uploadRoot() {
  return path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
}
function rootFile(key: string) {
  const root = uploadRoot();
  const file = path.resolve(root, key);
  if (!file.startsWith(`${root}${path.sep}`)) throw new AdminAuthError("FORBIDDEN", "样例存储路径无效", 409);
  return file;
}

async function readSamplePhoto(): Promise<{ bytes: Buffer; sha256: string }> {
  const bytes = await readFile(path.join(SAMPLE_ASSET_DIR, SAMPLE_ASSET_FILENAME));
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function storeSampleEvidence(datasetId: string): Promise<{
  originalKey: string;
  previewKey: string;
  sha256: string;
  byteLength: number;
}> {
  const { bytes, sha256 } = await readSamplePhoto();
  const base = `sample-evidence/${datasetId}/feed`;
  const originalKey = `${base}.original`;
  const previewKey = `${base}.preview.webp`;
  const originalFile = rootFile(originalKey);
  const previewFile = rootFile(previewKey);
  await mkdir(path.dirname(originalFile), { recursive: true });
  await writeFile(originalFile, bytes);
  const resized = sharp(bytes).rotate().resize({ width: 1200, withoutEnlargement: true });
  const meta = await resized.metadata();
  const width = Math.max(1, meta.width ?? 900);
  const height = Math.max(1, meta.height ?? 64);
  const svg = Buffer.from(
    `<svg width="${width}" height="64"><rect width="100%" height="100%" fill="#111" fill-opacity=".72"/><text x="16" y="40" fill="white" font-size="24">${SAMPLE_WATERMARK}</text></svg>`,
  );
  const preview = await resized.composite([{ input: svg, gravity: "south" }]).webp({ quality: 88 }).toBuffer();
  await writeFile(previewFile, preview);
  return { originalKey, previewKey, sha256, byteLength: bytes.byteLength };
}

type Db = Prisma.TransactionClient;

/** Optional creation metadata carried across reset/restore so an identical create
 * request can be recognized after the dataset was rebuilt with a new revision. */
export type DemoCreationMetadata = {
  name: string;
  scenario: DemoScenario;
  digest: string;
};

export type DemoManifest = {
  schemaVersion: 1;
  scenario: DemoScenario;
  sample: true;
  demoDatasetId: string;
  owners: { userId: string; petId: string | null };
  users: string[];
  pets: string[];
  providerProfiles: string[];
  orders: string[];
  careContracts: string[];
  visits: string[];
  tasks: string[];
  evidences: string[];
  verifications: string[];
  reports: string[];
  billing: string[];
  orderEvents: string[];
  notifications: string[];
  walletEntries: string[];
  complaints: string[];
  complaintMessages: string[];
  issues: string[];
  media: string[];
  privateStorageKeys: string[];
  /** Present on datasets created after this module version; absent on legacy rows. */
  creation?: DemoCreationMetadata;
  /** Fingerprints of the business rows this scenario created, captured at finish. */
  baseline?: DemoBaseline;
};

type ManifestBucket = Exclude<
  keyof DemoManifest,
  "schemaVersion" | "scenario" | "sample" | "demoDatasetId" | "owners" | "creation" | "baseline"
>;

export const DELETE_BUCKET_ORDER: ManifestBucket[] = [
  "complaintMessages",
  "complaints",
  "walletEntries",
  "notifications",
  "orderEvents",
  "billing",
  "reports",
  "verifications",
  "evidences",
  "issues",
  "tasks",
  "visits",
  "careContracts",
  "orders",
  "providerProfiles",
  "media",
  "pets",
  "users",
];

/** Per-row fingerprint of all business records the scenario created. */
export type DemoBaseline = {
  rows: Record<string, string>;
};

function toJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}
function assertSuper(admin: AdminIdentity) {
  if (admin.role !== AdminRole.SUPER) {
    throw new AdminAuthError("FORBIDDEN", "仅超级管理员可操作演示数据集", 403);
  }
}
function emptyManifest(
  scenario: DemoScenario,
  datasetId: string,
  ownerId: string,
  petId: string | null,
): DemoManifest {
  return {
    schemaVersion: 1,
    scenario,
    sample: true,
    demoDatasetId: datasetId,
    owners: { userId: ownerId, petId },
    users: [ownerId],
    pets: petId ? [petId] : [],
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

function readManifest(raw: Prisma.JsonValue): DemoManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || obj.sample !== true) return null;
  return raw as unknown as DemoManifest;
}

function sampleRuleFindings(datasetId: string, taskId: string) {
  return {
    source: "SAMPLE_RULE",
    sample: true,
    visualModelRan: false,
    visualModelPassed: false,
    note: "样例规则判定，非真实视觉模型；仅用于演示分类与报告结构",
    datasetId,
    taskId,
  };
}

function sampleRuleRecordOnly(datasetId: string, taskId: string) {
  return {
    source: "SAMPLE_RULE",
    sample: true,
    visualModelRan: false,
    visualModelPassed: false,
    recordOnly: true,
    note: "样例记录型任务，无图片证据；判定为样例人工确认，不推断任何画面内容",
    datasetId,
    taskId,
  };
}

export function canonicalContractHash(payload: unknown): string {
  const canonical = canonicalJson(payload);
  return createHash("sha256").update(canonical).digest("hex");
}
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function digestPayload(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function creationDigest(name: string, scenario: DemoScenario): string {
  return digestPayload({ name: name.slice(0, 80), scenario });
}

/** The creation metadata recorded at create time, falling back to the mutable
 * mutable name/scenario only for legacy datasets with no stored metadata. */
function creationMetaOf(row: {
  name: string;
  scenario: string;
  manifest: Prisma.JsonValue;
}): DemoCreationMetadata {
  const manifest = readManifest(row.manifest);
  if (manifest?.creation) return manifest.creation;
  const scenario = row.scenario as DemoScenario;
  return { name: row.name, scenario, digest: creationDigest(row.name, scenario) };
}

async function acquireDatasetLock(tx: Db, datasetId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"dataset:" + datasetId}))`;
}

async function acquireRequestLock(tx: Db, requestKey: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"request:" + requestKey}))`;
}

export async function listDemoDataSets(admin: AdminIdentity) {
  assertSuper(admin);
  const rows = await prisma.demoDataSet.findMany({
    where: { createdByAdminId: admin.id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      scenario: true,
      status: true,
      revision: true,
      initializedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return rows.map((row) => ({
    ...row,
    scenarioLabel: DEMO_SCENARIOS[row.scenario as DemoScenario] ?? row.scenario,
  }));
}

export async function getDemoDataSet(admin: AdminIdentity, id: string) {
  assertSuper(admin);
  const row = await prisma.demoDataSet.findFirst({ where: { id, createdByAdminId: admin.id } });
  if (!row) throw new AdminAuthError("FORBIDDEN", "演示数据集不存在或无权访问", 404);
  return {
    ...row,
    scenarioLabel: DEMO_SCENARIOS[row.scenario as DemoScenario] ?? row.scenario,
  };
}

/**
 * Idempotent creation entrypoint. Same requestKey returns the original row:
 * the stored create digest is compared (not the mutable name/scenario), so a
 * retry after a reset/restore still returns the dataset. A different payload
 * under a reused key is rejected with 409.
 */
export async function createDemoDataSet(
  admin: AdminIdentity,
  input: { name: string; scenario: DemoScenario; requestKey: string },
) {
  assertSuper(admin);
  const trimmedName = input.name.slice(0, 80);
  const requestedDigest = creationDigest(trimmedName, input.scenario);

  const evaluateExisting = async (row: {
    id: string;
    createdByAdminId: string;
    name: string;
    scenario: string;
    manifest: Prisma.JsonValue;
  }) => {
    if (row.createdByAdminId !== admin.id) {
      throw new AdminAuthError("FORBIDDEN", "请求键已被其他管理员占用", 409);
    }
    const meta = creationMetaOf(row);
    if (meta.digest !== requestedDigest) {
      throw new AdminAuthError("FORBIDDEN", "相同请求键不得变更创建参数", 409);
    }
    return row.id;
  };

  const existing = await prisma.demoDataSet.findUnique({ where: { requestKey: input.requestKey } });
  if (existing) {
    const id = await evaluateExisting(existing);
    return prisma.demoDataSet.findUniqueOrThrow({ where: { id } });
  }

  return prisma.$transaction(async (tx) => {
    await acquireRequestLock(tx, input.requestKey);
    const race = await tx.demoDataSet.findUnique({ where: { requestKey: input.requestKey } });
    if (race) {
      const id = await evaluateExisting(race);
      return tx.demoDataSet.findUniqueOrThrow({ where: { id } });
    }
    const dataset = await tx.demoDataSet.create({
      data: {
        name: trimmedName,
        scenario: input.scenario,
        ownerId: "pending",
        providerUserId: "pending",
        status: "BUILDING",
        manifest: toJson({ pending: true }),
        createdByAdminId: admin.id,
        requestKey: input.requestKey,
      },
    });
    const built = await buildScenario(tx, dataset.id, input.scenario, admin.id);
    const baseline = await captureBaseline(tx, built.manifest);
    const manifest: DemoManifest = {
      ...built.manifest,
      creation: { name: trimmedName, scenario: input.scenario, digest: requestedDigest },
      baseline,
    };
    const updated = await tx.demoDataSet.update({
      where: { id: dataset.id },
      data: {
        ownerId: built.ownerId,
        providerUserId: built.providerUserId,
        status: "ACTIVE",
        manifest: toJson(manifest),
        initializedAt: new Date(),
        revision: { increment: 1 },
      },
    });
    await recordAdminAction(
      {
        adminId: admin.id,
        action: FIXTURE_SUFFIX,
        targetType: "DEMO_DATASET",
        targetId: dataset.id,
        detail: { actorType: "ADMIN", sample: true, scenario: input.scenario, demoDatasetId: dataset.id },
      },
      tx,
    );
    return updated;
  });
}

export async function previewDemoReset(admin: AdminIdentity, id: string) {
  assertSuper(admin);
  const row = await getDemoDataSet(admin, id);
  const manifest = readManifest(row.manifest);
  if (!manifest) throw new AdminAuthError("FORBIDDEN", "数据集清单缺失", 409);
  const counts: Record<string, number> = {};
  for (const bucket of DELETE_BUCKET_ORDER) counts[bucket] = manifest[bucket].length;
  const sharedMediaKeys = await prisma.media.findMany({
    where: { id: { in: manifest.media } },
    select: { storageKey: true },
  });
  return {
    datasetId: row.id,
    scenario: row.scenario,
    scenarioLabel: row.scenarioLabel,
    revision: row.revision,
    counts,
    retainedSharedMediaKeys: sharedMediaKeys.map((m) => m.storageKey),
    retainedPrivateStorageKeys: manifest.privateStorageKeys,
    sample: true as const,
  };
}

type ReceiptResult = { datasetId: string; scenario: string; revision: number };

function completedReceipt(job: { result: Prisma.JsonValue } | null, kind: string): ReceiptResult | null {
  void kind;
  const result = job?.result as Record<string, unknown> | null;
  if (!result || typeof result.datasetId !== "string" || typeof result.revision !== "number") return null;
  return { datasetId: result.datasetId, scenario: String(result.scenario ?? ""), revision: result.revision };
}

function canonicalResetInput(datasetId: string, scenario: DemoScenario, expectedRevision: number, previewJobId?: string) {
  return digestPayload({ datasetId, scenario, expectedRevision, previewJobId: previewJobId ?? null });
}

function canonicalRestoreInput(datasetId: string, jobId: string, expectedRevision: number) {
  return digestPayload({ datasetId, jobId, expectedRevision });
}

async function receiptDataset(tx: Db, result: ReceiptResult) {
  return tx.demoDataSet.findUniqueOrThrow({ where: { id: result.datasetId } });
}

/** Idempotent canonical-payload check for a maintenance job. Returns the dataset
 * row when the same request already completed, throws 409 for a different payload. */
async function reconcileCompletedJob(
  tx: Db,
  job: { status: string; result: Prisma.JsonValue; input: Prisma.JsonValue },
  expectedDigest: string,
) {
  const storedInput = job.input as Record<string, unknown> | null;
  const storedDigest = storedInput && typeof storedInput.digest === "string" ? storedInput.digest : null;
  if (storedDigest === null) {
    throw new AdminAuthError("FORBIDDEN", "维护任务缺少载荷指纹，请使用新的请求键", 409);
  }
  if (storedDigest !== expectedDigest) {
    throw new AdminAuthError("FORBIDDEN", "相同请求键不得变更请求参数", 409);
  }
  if (job.status === "COMPLETED") {
    const receipt = completedReceipt({ result: job.result }, "");
    if (receipt) {
      const dataset = await receiptDataset(tx, receipt);
      return { dataset, reused: true as const };
    }
  }
  if (job.status === "EXECUTING" || job.status === "FAILED" || job.status === "PREVIEW") {
    throw new AdminAuthError("FORBIDDEN", "相同请求键的维护任务尚未完成", 409);
  }
  throw new AdminAuthError("FORBIDDEN", "维护任务状态异常，无法继续", 409);
}

/**
 * Reset runs entirely inside one transaction guarded by an advisory lock on the
 * dataset id, covering idempotency, revision check, checks, backup, delete,
 * rebuild, job completion and audit. This removes the pre-transaction gap where
 * a concurrent writer could slip in between the check and the delete.
 */
export async function resetDemoDataSet(
  admin: AdminIdentity,
  id: string,
  input: { scenario: DemoScenario; requestKey: string; expectedRevision: number; previewJobId?: string },
) {
  assertSuper(admin);
  const jobKey = `demo-reset:${id}:${input.requestKey}`;
  const expectedDigest = canonicalResetInput(id, input.scenario, input.expectedRevision, input.previewJobId);

  return prisma.$transaction(
    async (tx) => {
      await acquireDatasetLock(tx, id);
      await acquireRequestLock(tx, jobKey);

      const priorJob = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
      if (priorJob) {
        if (priorJob.createdByAdminId !== admin.id) {
          throw new AdminAuthError("FORBIDDEN", "请求键已被其他管理员占用", 409);
        }
        const reconciled = await reconcileCompletedJob(tx, priorJob, expectedDigest);
        return { dataset: reconciled.dataset, reused: true as const, jobId: priorJob.id };
      }

      const row = await tx.demoDataSet.findUnique({ where: { id } });
      if (!row || row.createdByAdminId !== admin.id) {
        throw new AdminAuthError("FORBIDDEN", "演示数据集不存在或无权访问", 404);
      }
      if (row.revision !== input.expectedRevision) {
        throw new AdminAuthError("FORBIDDEN", "数据集版本已变更，请刷新后重试", 409);
      }
      const manifest = readManifest(row.manifest);
      if (!manifest) throw new AdminAuthError("FORBIDDEN", "数据集清单缺失", 409);

      let usedGraph: OwnedGraph | null = null;
      if (input.previewJobId) {
        const receipt = await tx.dataMaintenanceJob.findUnique({ where: { id: input.previewJobId } });
        const scopeInput = receipt?.input as { datasetId?: string; fingerprint?: string } | null;
        if (!receipt || receipt.kind !== "DEMO_USED_PREVIEW" || receipt.createdByAdminId !== admin.id || scopeInput?.datasetId !== id || !receipt.expiresAt || receipt.expiresAt < new Date()) throw new AdminAuthError("FORBIDDEN", "清理预览无效或已过期，请重新分析", 409);
        usedGraph = await collectOwnedGraph(tx, id, admin.id);
        if (usedGraph.blocked.length) throw new AdminAuthError("FORBIDDEN", "存在其他账号的关联记录，不能清理", 409);
        if (scopeInput.fingerprint !== usedGraph.fingerprint) throw new AdminAuthError("FORBIDDEN", "预览后数据发生变化，请重新分析范围", 409);
      } else {
        await assertNoOutsideReferences(tx, manifest);
        await assertScenarioUnchanged(tx, manifest);
      }
      const preview = usedGraph ? { counts: Object.fromEntries(Object.entries(usedGraph.buckets).map(([name, ids]) => [name, ids.length])) } : await previewWithinManifest(tx, manifest);
      const backup: DemoBackup = usedGraph
        ? { version: 1, sample: true, datasetId: id, capturedAt: new Date().toISOString(), manifest, rows: usedGraph.rows, owned: true }
        : await snapshotManifest(tx, manifest);

      const job = await tx.dataMaintenanceJob.create({
        data: {
          kind: RESET_JOB_KIND,
          status: "EXECUTING",
          createdByAdminId: admin.id,
          requestKey: jobKey,
          input: toJson({
            datasetId: id,
            scenario: input.scenario,
            expectedRevision: input.expectedRevision,
            digest: expectedDigest,
            kind: RESET_JOB_KIND,
          }),
          preview: toJson(preview),
          backup: toJson(backup),
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
        },
      });

      if (usedGraph) await deleteOwnedGraph(tx, usedGraph);
      else { await deleteManifest(tx, manifest); await deleteDemoUsers(tx, manifest); }
      const rebuilt = await buildScenario(tx, id, input.scenario, admin.id);
      const baseline = await captureBaseline(tx, rebuilt.manifest);
      const nextManifest: DemoManifest = {
        ...rebuilt.manifest,
        creation: manifest.creation ?? creationMetaOf({ name: row.name, scenario: row.scenario, manifest: row.manifest }),
        baseline,
      };
      const updated = await tx.demoDataSet.update({
        where: { id },
        data: {
          status: "ACTIVE",
          scenario: input.scenario,
          ownerId: rebuilt.ownerId,
          providerUserId: rebuilt.providerUserId,
          manifest: toJson(nextManifest),
          revision: { increment: 1 },
          initializedAt: new Date(),
        },
      });
      await tx.dataMaintenanceJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          result: toJson({ datasetId: updated.id, scenario: input.scenario, revision: updated.revision }),
        },
      });
      await recordAdminAction(
        {
          adminId: admin.id,
          action: "DEMO_DATASET_RESET",
          targetType: "DEMO_DATASET",
          targetId: id,
          detail: { actorType: "ADMIN", sample: true, scenario: input.scenario, jobId: job.id },
        },
        tx,
      );
      return { dataset: updated, reused: false as const, jobId: job.id };
    },
    { timeout: 30000, maxWait: 15000 },
  );
}

/**
 * Restore is symmetric to reset: one transaction under the dataset lock,
 * canonical-payload idempotency first (a completed receipt is returned, not a
 * revision conflict), then the fresh manifest is replaced by the immutable
 * reset backup. A restore job that already restored the same old backup cannot
 * be reused after new business landed because the reset backup is immutable and
 * the fresh-manifest fingerprint guard blocks. This path allocates a separate
 * job kind so a retried restore returns the recorded receipt.
 */
export async function restoreDemoDataSet(
  admin: AdminIdentity,
  id: string,
  input: { jobId: string; requestKey: string; expectedRevision: number },
) {
  assertSuper(admin);
  const jobKey = `demo-restore:${id}:${input.requestKey}`;
  const expectedDigest = canonicalRestoreInput(id, input.jobId, input.expectedRevision);

  return prisma.$transaction(
    async (tx) => {
      await acquireDatasetLock(tx, id);
      await acquireRequestLock(tx, jobKey);

      const priorJob = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
      if (priorJob) {
        if (priorJob.createdByAdminId !== admin.id) {
          throw new AdminAuthError("FORBIDDEN", "请求键已被其他管理员占用", 409);
        }
        const reconciled = await reconcileCompletedJob(tx, priorJob, expectedDigest);
        return { dataset: reconciled.dataset, jobId: priorJob.id, reused: true as const };
      }

      const row = await tx.demoDataSet.findUnique({ where: { id } });
      if (!row || row.createdByAdminId !== admin.id) {
        throw new AdminAuthError("FORBIDDEN", "演示数据集不存在或无权访问", 404);
      }

      const resetJob = await tx.dataMaintenanceJob.findUnique({ where: { id: input.jobId } });
      if (
        !resetJob ||
        resetJob.kind !== RESET_JOB_KIND ||
        resetJob.createdByAdminId !== admin.id ||
        resetJob.status !== "COMPLETED"
      ) {
        throw new AdminAuthError("FORBIDDEN", "备份任务不属于该演示数据集或尚未完成", 409);
      }
      const resetInput = resetJob.input as Record<string, unknown> | null;
      if (!resetInput || resetInput.datasetId !== id) {
        throw new AdminAuthError("FORBIDDEN", "备份任务不属于该演示数据集", 409);
      }
      if (row.revision !== input.expectedRevision) {
        throw new AdminAuthError("FORBIDDEN", "数据集版本已变更，请刷新后重试", 409);
      }
      const resetResult = resetJob.result as { revision?: number } | null;
      if (resetResult?.revision !== row.revision) throw new AdminAuthError("FORBIDDEN", "该备份之后数据集已有新的维护操作，不能覆盖恢复", 409);
      const previousRestore = await tx.dataMaintenanceJob.findFirst({ where: { kind: RESTORE_JOB_KIND, status: "COMPLETED", createdByAdminId: admin.id, input: { path: ["jobId"], equals: resetJob.id } }, select: { id: true } });
      if (previousRestore) throw new AdminAuthError("FORBIDDEN", "该备份已经恢复，请查看原恢复回执", 409);
      const backup = resetJob.backup as DemoBackup | null;
      if (!backup || backup.sample !== true || !Array.isArray(backup.rows)) {
        throw new AdminAuthError("FORBIDDEN", "备份内容缺失或不完整", 409);
      }
      if (backup.datasetId !== id) {
        throw new AdminAuthError("FORBIDDEN", "备份任务不属于该演示数据集", 409);
      }

      const current = readManifest(row.manifest);
      if (!current) throw new AdminAuthError("FORBIDDEN", "当前数据集清单缺失", 409);
      await assertNoOutsideReferences(tx, current);
      await assertScenarioUnchanged(tx, current);
      await assertNoForeignBusiness(backup);

      const restorePreview = await previewWithinManifest(tx, current);
      const job = await tx.dataMaintenanceJob.create({
        data: {
          kind: RESTORE_JOB_KIND,
          status: "EXECUTING",
          createdByAdminId: admin.id,
          requestKey: jobKey,
          input: toJson({
            datasetId: id,
            jobId: input.jobId,
            expectedRevision: input.expectedRevision,
            digest: expectedDigest,
            kind: RESTORE_JOB_KIND,
          }),
          preview: toJson(restorePreview),
          backup: toJson({ version: 1, sample: true, datasetId: id, resetJobId: resetJob.id }),
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
        },
      });

      await deleteManifest(tx, current);
      await deleteDemoUsers(tx, current);
      if (backup.owned) await restoreOwnedRows(tx, backup.rows);
      else await restoreRows(tx, backup);
      await restoreWalletConsistency(tx, backup);

      const restoredManifest: DemoManifest = {
        ...backup.manifest,
        creation: backup.manifest.creation ?? current.creation,
        baseline: backup.manifest.baseline ?? current.baseline,
      };
      const providerUserId = restoredManifest.users[1] ?? restoredManifest.owners.userId;
      const restored = await tx.demoDataSet.update({
        where: { id },
        data: {
          status: "ACTIVE",
          scenario: restoredManifest.scenario,
          ownerId: restoredManifest.owners.userId,
          providerUserId,
          manifest: toJson(restoredManifest),
          revision: { increment: 1 },
          initializedAt: new Date(),
        },
      });
      await tx.dataMaintenanceJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          result: toJson({
            datasetId: restored.id,
            scenario: restoredManifest.scenario,
            revision: restored.revision,
            restoredJobId: resetJob.id,
          }),
        },
      });
      await recordAdminAction(
        {
          adminId: admin.id,
          action: "DEMO_DATASET_RESTORE",
          targetType: "DEMO_DATASET",
          targetId: id,
          detail: {
            actorType: "ADMIN",
            sample: true,
            restoredJobId: resetJob.id,
            scenario: restoredManifest.scenario,
            jobId: job.id,
          },
        },
        tx,
      );
      return { dataset: restored, jobId: job.id, reused: false as const };
    },
    { timeout: 30000, maxWait: 15000 },
  );
}

async function previewWithinManifest(tx: Db, manifest: DemoManifest) {
  const counts: Record<string, number> = {};
  for (const bucket of DELETE_BUCKET_ORDER) counts[bucket] = manifest[bucket].length;
  const outside = await findOutsideRows(tx, manifest);
  return { counts, outside, sample: true as const };
}

/**
 * Any row referencing manifest membership but absent from the manifest is an
 * outside business record. Session revocation is not business data and is
 * excluded here (it is removed by deleteDemoUsers anyway).
 */
async function findOutsideRows(
  tx: Db,
  manifest: DemoManifest,
): Promise<Array<{ model: string; count: number }>> {
  const outside: Array<{ model: string; count: number }> = [];
  const owners = manifest.owners.userId ? [manifest.owners.userId] : manifest.users;
  if (manifest.users.length) {
    const extra = await tx.order.findMany({
      where: { ownerId: { in: manifest.users }, id: { notIn: manifest.orders } },
      select: { id: true },
    });
    if (extra.length) outside.push({ model: "order", count: extra.length });

    const agents = await tx.agentSession.findMany({
      where: { ownerId: { in: manifest.users } },
      select: { id: true },
    });
    if (agents.length) outside.push({ model: "agentSession", count: agents.length });

    const wallet = await tx.walletEntry.findMany({
      where: { userId: { in: manifest.users }, id: { notIn: manifest.walletEntries } },
      select: { id: true },
    });
    if (wallet.length) outside.push({ model: "walletEntry", count: wallet.length });

    const pets = await tx.pet.findMany({
      where: { ownerId: { in: owners }, id: { notIn: manifest.pets } },
      select: { id: true },
    });
    if (pets.length) outside.push({ model: "pet", count: pets.length });

    const media = await tx.media.findMany({
      where: { ownerId: { in: manifest.users }, id: { notIn: manifest.media } },
      select: { id: true },
    });
    if (media.length) outside.push({ model: "media", count: media.length });

    const complaints = await tx.complaint.findMany({
      where: { orderId: { in: manifest.orders }, id: { notIn: manifest.complaints } },
      select: { id: true },
    });
    if (complaints.length) outside.push({ model: "complaint", count: complaints.length });

    const messages = await tx.complaintMessage.findMany({
      where: { complaintId: { in: manifest.complaints }, id: { notIn: manifest.complaintMessages } },
      select: { id: true },
    });
    if (messages.length) outside.push({ model: "complaintMessage", count: messages.length });
  }
  if (manifest.pets.length) {
    const entries = await tx.careEntry.count({ where: { petId: { in: manifest.pets } } });
    if (entries) outside.push({ model: "careEntry", count: entries });
  }
  return outside;
}

async function assertNoOutsideReferences(tx: Db, manifest: DemoManifest) {
  const outside = await findOutsideRows(tx, manifest);
  if (outside.length > 0) {
    throw new AdminAuthError(
      "FORBIDDEN",
      `存在不属于本清单的新业务（${outside.map((o) => `${o.model}:${o.count}`).join(",")}），请先在预览中确认`,
      409,
    );
  }
  if (manifest.orders.length === 0) return;
  const outsideWallet = await tx.walletEntry.findFirst({
    where: { orderId: { in: manifest.orders }, userId: { notIn: manifest.users } },
    select: { id: true },
  });
  if (outsideWallet) throw new AdminAuthError("FORBIDDEN", "存在外部用户共享订单资产，无法重置", 409);
  const outsideComplaint = await tx.complaint.findFirst({
    where: { orderId: { in: manifest.orders }, complainantUserId: { notIn: manifest.users } },
    select: { id: true },
  });
  if (outsideComplaint) throw new AdminAuthError("FORBIDDEN", "存在外部用户投诉关联，无法重置", 409);
  const foreignPayment = await tx.order.findFirst({
    where: { id: { in: manifest.orders }, paidPaymentId: { not: null } },
    select: { id: true },
  });
  if (foreignPayment) throw new AdminAuthError("FORBIDDEN", "订单已关联真实支付，无法重置", 409);
}

/**
 * Any in-place update to a manifest business row since the scenario finished
 * changes its updatedAt or field values, detected via a fingerprint compare.
 * The baseline carries fingerprints of every manifest row captured at finish.
 * Datasets built before baselines existed fall back to an ownership check only.
 */
async function assertScenarioUnchanged(tx: Db, manifest: DemoManifest) {
  if (!manifest.baseline) {
    await assertOwnershipOnly(tx, manifest);
    return;
  }
  const current = await captureBaseline(tx, manifest);
  for (const [key, fingerprint] of Object.entries(manifest.baseline.rows)) {
    const now = current.rows[key];
    if (!now) {
      throw new AdminAuthError("FORBIDDEN", `清单业务记录已删除（${key}），无法重置`, 409);
    }
    if (now !== fingerprint) {
      throw new AdminAuthError("FORBIDDEN", `清单业务记录已被修改（${key}），请先在备份中确认`, 409);
    }
  }
}

async function assertOwnershipOnly(tx: Db, manifest: DemoManifest) {
  if (manifest.orders.length === 0) return;
  const orders = await tx.order.findMany({
    where: { id: { in: manifest.orders } },
    select: { id: true, ownerId: true, petId: true },
  });
  for (const order of orders) {
    if (!manifest.users.includes(order.ownerId)) {
      throw new AdminAuthError("FORBIDDEN", "订单归属已变更，无法重置", 409);
    }
    if (!manifest.pets.includes(order.petId)) {
      throw new AdminAuthError("FORBIDDEN", "订单宠物已变更，无法重置", 409);
    }
  }
}

/** Stable per-row fingerprint used to detect in-place modification. */
function fingerprintRow(updatedAt: Date | null, data: unknown): string {
  const ts = updatedAt ? updatedAt.getTime().toString() : "";
  return digestPayload({ ts, data: canonicalJson(data) });
}

async function captureBaseline(tx: Db, manifest: DemoManifest): Promise<DemoBaseline> {
  const rows: Record<string, string> = {};
  const pets = await tx.pet.findMany({ where: { id: { in: manifest.pets } } });
  for (const p of pets) rows[`Pet:${p.id}`] = fingerprintRow(p.updatedAt, p);
  const orders = await tx.order.findMany({ where: { id: { in: manifest.orders } } });
  for (const o of orders) rows[`Order:${o.id}`] = fingerprintRow(o.updatedAt, o);
  const contracts = await tx.careContractV13.findMany({ where: { id: { in: manifest.careContracts } } });
  for (const c of contracts) rows[`CareContractV13:${c.id}`] = fingerprintRow(null, c);
  const visits = await tx.visitV13.findMany({ where: { id: { in: manifest.visits } } });
  for (const v of visits) rows[`VisitV13:${v.id}`] = fingerprintRow(null, v);
  const tasks = await tx.taskV13.findMany({ where: { id: { in: manifest.tasks } } });
  for (const t of tasks) rows[`TaskV13:${t.id}`] = fingerprintRow(t.updatedAt, t);
  const evidences = await tx.evidenceV13.findMany({ where: { id: { in: manifest.evidences } } });
  for (const e of evidences) rows[`EvidenceV13:${e.id}`] = fingerprintRow(null, e);
  const verifications = await tx.verificationV13.findMany({ where: { id: { in: manifest.verifications } } });
  for (const v of verifications) rows[`VerificationV13:${v.id}`] = fingerprintRow(null, v);
  const reports = await tx.reportV13.findMany({ where: { id: { in: manifest.reports } } });
  for (const r of reports) rows[`ReportV13:${r.id}`] = fingerprintRow(null, r);
  const billing = await tx.billingEntryV13.findMany({ where: { id: { in: manifest.billing } } });
  for (const b of billing) rows[`BillingEntryV13:${b.id}`] = fingerprintRow(null, b);
  const issues = await tx.issueV13.findMany({ where: { id: { in: manifest.issues } } });
  for (const i of issues) rows[`IssueV13:${i.id}`] = fingerprintRow(i.updatedAt, i);
  const notes = await tx.notificationV13.findMany({ where: { id: { in: manifest.notifications } } });
  for (const n of notes) rows[`NotificationV13:${n.id}`] = fingerprintRow(null, n);
  const events = await tx.orderEventV13.findMany({ where: { id: { in: manifest.orderEvents } } });
  for (const e of events) rows[`OrderEventV13:${e.id}`] = fingerprintRow(null, e);
  const wallet = await tx.walletEntry.findMany({ where: { id: { in: manifest.walletEntries } } });
  for (const w of wallet) rows[`WalletEntry:${w.id}`] = fingerprintRow(null, w);
  const complaints = await tx.complaint.findMany({ where: { id: { in: manifest.complaints } } });
  for (const c of complaints) rows[`Complaint:${c.id}`] = fingerprintRow(c.updatedAt, c);
  const messages = await tx.complaintMessage.findMany({ where: { id: { in: manifest.complaintMessages } } });
  for (const m of messages) rows[`ComplaintMessage:${m.id}`] = fingerprintRow(null, m);
  const media = await tx.media.findMany({ where: { id: { in: manifest.media } } });
  for (const m of media) rows[`Media:${m.id}`] = fingerprintRow(null, m);
  return { rows };
}

async function assertNoForeignBusiness(backup: DemoBackup) {
  const ownedUsers = new Set(backup.manifest.users);
  const userRows = backup.rows.filter((r) => r.model === "User");
  for (const r of userRows) {
    const id = r.data.id as string;
    if (!ownedUsers.has(id)) {
      throw new AdminAuthError("FORBIDDEN", "备份包含非本数据集的用户记录", 409);
    }
  }
}

export type DemoBackupRow = { model: string; data: Record<string, unknown> };

export type DemoBackup = {
  version: 1;
  sample: true;
  datasetId: string;
  capturedAt: string;
  manifest: DemoManifest;
  rows: DemoBackupRow[];
  owned?: boolean;
};

async function snapshotManifest(tx: Db, manifest: DemoManifest): Promise<DemoBackup> {
  const rows: DemoBackupRow[] = [];
  const users = await tx.user.findMany({ where: { id: { in: manifest.users } } });
  // Private full rows including protected phone, only for owned fake users.
  // The raw backup stays inside DataMaintenanceJob and is never surfaced publicly.
  for (const u of users) rows.push({ model: "User", data: u as unknown as Record<string, unknown> });
  const pets = await tx.pet.findMany({ where: { id: { in: manifest.pets } } });
  for (const p of pets) rows.push({ model: "Pet", data: p as unknown as Record<string, unknown> });
  const providers = await tx.providerProfile.findMany({ where: { id: { in: manifest.providerProfiles } } });
  for (const p of providers) rows.push({ model: "ProviderProfile", data: p as unknown as Record<string, unknown> });
  const orders = await tx.order.findMany({ where: { id: { in: manifest.orders } } });
  for (const o of orders) rows.push({ model: "Order", data: o as unknown as Record<string, unknown> });
  const contracts = await tx.careContractV13.findMany({ where: { id: { in: manifest.careContracts } } });
  for (const c of contracts) rows.push({ model: "CareContractV13", data: c as unknown as Record<string, unknown> });
  const visits = await tx.visitV13.findMany({ where: { id: { in: manifest.visits } } });
  for (const v of visits) rows.push({ model: "VisitV13", data: v as unknown as Record<string, unknown> });
  const tasks = await tx.taskV13.findMany({ where: { id: { in: manifest.tasks } } });
  for (const t of tasks) rows.push({ model: "TaskV13", data: t as unknown as Record<string, unknown> });
  const evidences = await tx.evidenceV13.findMany({ where: { id: { in: manifest.evidences } } });
  for (const e of evidences) rows.push({ model: "EvidenceV13", data: e as unknown as Record<string, unknown> });
  const verifications = await tx.verificationV13.findMany({ where: { id: { in: manifest.verifications } } });
  for (const v of verifications) rows.push({ model: "VerificationV13", data: v as unknown as Record<string, unknown> });
  const reports = await tx.reportV13.findMany({ where: { id: { in: manifest.reports } } });
  for (const r of reports) rows.push({ model: "ReportV13", data: r as unknown as Record<string, unknown> });
  const billing = await tx.billingEntryV13.findMany({ where: { id: { in: manifest.billing } } });
  for (const b of billing) rows.push({ model: "BillingEntryV13", data: b as unknown as Record<string, unknown> });
  const issues = await tx.issueV13.findMany({ where: { id: { in: manifest.issues } } });
  for (const i of issues) rows.push({ model: "IssueV13", data: i as unknown as Record<string, unknown> });
  const notes = await tx.notificationV13.findMany({ where: { id: { in: manifest.notifications } } });
  for (const n of notes) rows.push({ model: "NotificationV13", data: n as unknown as Record<string, unknown> });
  const events = await tx.orderEventV13.findMany({ where: { id: { in: manifest.orderEvents } } });
  for (const e of events) rows.push({ model: "OrderEventV13", data: e as unknown as Record<string, unknown> });
  const wallet = await tx.walletEntry.findMany({ where: { id: { in: manifest.walletEntries } } });
  for (const w of wallet) rows.push({ model: "WalletEntry", data: w as unknown as Record<string, unknown> });
  const complaints = await tx.complaint.findMany({ where: { id: { in: manifest.complaints } } });
  for (const c of complaints) rows.push({ model: "Complaint", data: c as unknown as Record<string, unknown> });
  const messages = await tx.complaintMessage.findMany({ where: { id: { in: manifest.complaintMessages } } });
  for (const m of messages) rows.push({ model: "ComplaintMessage", data: m as unknown as Record<string, unknown> });
  const media = await tx.media.findMany({ where: { id: { in: manifest.media } } });
  for (const m of media) rows.push({ model: "Media", data: m as unknown as Record<string, unknown> });
  return { version: 1, sample: true, datasetId: manifest.demoDatasetId, capturedAt: new Date().toISOString(), manifest, rows };
}

async function restoreRows(tx: Db, backup: DemoBackup) {
  const order = [
    "User",
    "ProviderProfile",
    "Pet",
    "Order",
    "CareContractV13",
    "VisitV13",
    "TaskV13",
    "EvidenceV13",
    "VerificationV13",
    "ReportV13",
    "BillingEntryV13",
    "OrderEventV13",
    "NotificationV13",
    "WalletEntry",
    "Media",
    "Complaint",
    "ComplaintMessage",
  ] as const;
  for (const model of order) {
    const rows = backup.rows.filter((r) => r.model === model);
    for (const r of rows) {
      await insertRow(tx, model, r.data);
    }
  }
}

async function insertRow(tx: Db, model: string, data: Record<string, unknown>) {
  switch (model) {
    case "User":
      await tx.user.create({ data: data as unknown as Prisma.UserUncheckedCreateInput });
      return;
    case "ProviderProfile":
      await tx.providerProfile.create({ data: data as unknown as Prisma.ProviderProfileUncheckedCreateInput });
      return;
    case "Pet":
      await tx.pet.create({ data: data as unknown as Prisma.PetUncheckedCreateInput });
      return;
    case "Order":
      await tx.order.create({ data: data as unknown as Prisma.OrderUncheckedCreateInput });
      return;
    case "CareContractV13":
      await tx.careContractV13.create({ data: data as unknown as Prisma.CareContractV13UncheckedCreateInput });
      return;
    case "VisitV13":
      await tx.visitV13.create({ data: data as unknown as Prisma.VisitV13UncheckedCreateInput });
      return;
    case "TaskV13":
      await tx.taskV13.create({ data: data as unknown as Prisma.TaskV13UncheckedCreateInput });
      return;
    case "EvidenceV13":
      await tx.evidenceV13.create({ data: data as unknown as Prisma.EvidenceV13UncheckedCreateInput });
      return;
    case "VerificationV13":
      await tx.verificationV13.create({ data: data as unknown as Prisma.VerificationV13UncheckedCreateInput });
      return;
    case "ReportV13":
      await tx.reportV13.create({ data: data as unknown as Prisma.ReportV13UncheckedCreateInput });
      return;
    case "BillingEntryV13":
      await tx.billingEntryV13.create({ data: data as unknown as Prisma.BillingEntryV13UncheckedCreateInput });
      return;
    case "OrderEventV13":
      await tx.orderEventV13.create({ data: data as unknown as Prisma.OrderEventV13UncheckedCreateInput });
      return;
    case "NotificationV13":
      await tx.notificationV13.create({ data: data as unknown as Prisma.NotificationV13UncheckedCreateInput });
      return;
    case "WalletEntry":
      await tx.walletEntry.create({ data: data as unknown as Prisma.WalletEntryUncheckedCreateInput });
      return;
    case "Media":
      await tx.media.create({ data: data as unknown as Prisma.MediaUncheckedCreateInput });
      return;
    case "Complaint":
      await tx.complaint.create({ data: data as unknown as Prisma.ComplaintUncheckedCreateInput });
      return;
    case "ComplaintMessage":
      await tx.complaintMessage.create({ data: data as unknown as Prisma.ComplaintMessageUncheckedCreateInput });
      return;
    default:
      throw new AdminAuthError("FORBIDDEN", `不可恢复的模型：${model}`, 409);
  }
}

/**
 * Preserve the walletCents captured in the backup and verify the latest
 * ordered ledger entry per owner matches it. If no ledger entry exists the
 * captured balance is kept as-is (unsorted recompute never runs).
 */
async function restoreWalletConsistency(tx: Db, backup: DemoBackup) {
  const userRows = backup.rows.filter((r) => r.model === "User");
  for (const user of userRows) {
    const userId = user.data.id as string;
    const capturedWalletCents = user.data.walletCents;
    if (typeof capturedWalletCents !== "number") continue;
    const latest = await tx.walletEntry.findFirst({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { balanceAfterCents: true },
    });
    if (latest && latest.balanceAfterCents !== capturedWalletCents) {
      throw new AdminAuthError("FORBIDDEN", "恢复后的模拟余额与流水不一致，请人工核查", 409);
    }
    await tx.user.update({ where: { id: userId }, data: { walletCents: capturedWalletCents } });
  }
}

async function deleteManifest(tx: Db, manifest: DemoManifest) {
  if (manifest.complaintMessages.length)
    await tx.complaintMessage.deleteMany({ where: { id: { in: manifest.complaintMessages } } });
  if (manifest.complaints.length)
    await tx.complaint.deleteMany({ where: { id: { in: manifest.complaints } } });
  if (manifest.walletEntries.length)
    await tx.walletEntry.deleteMany({
      where: { id: { in: manifest.walletEntries }, userId: { in: manifest.users } },
    });
  if (manifest.notifications.length)
    await tx.notificationV13.deleteMany({ where: { id: { in: manifest.notifications } } });
  if (manifest.orderEvents.length)
    await tx.orderEventV13.deleteMany({ where: { id: { in: manifest.orderEvents } } });
  if (manifest.billing.length)
    await tx.billingEntryV13.deleteMany({ where: { id: { in: manifest.billing } } });
  if (manifest.reports.length)
    await tx.reportV13.deleteMany({ where: { id: { in: manifest.reports } } });
  if (manifest.verifications.length)
    await tx.verificationV13.deleteMany({ where: { id: { in: manifest.verifications } } });
  if (manifest.evidences.length)
    await tx.evidenceV13.deleteMany({ where: { id: { in: manifest.evidences } } });
  if (manifest.issues.length) await tx.issueV13.deleteMany({ where: { id: { in: manifest.issues } } });
  if (manifest.tasks.length) await tx.taskV13.deleteMany({ where: { id: { in: manifest.tasks } } });
  if (manifest.visits.length) await tx.visitV13.deleteMany({ where: { id: { in: manifest.visits } } });
  if (manifest.careContracts.length)
    await tx.careContractV13.deleteMany({ where: { id: { in: manifest.careContracts } } });
  if (manifest.orders.length) await tx.order.deleteMany({ where: { id: { in: manifest.orders } } });
  if (manifest.providerProfiles.length)
    await tx.providerProfile.deleteMany({ where: { id: { in: manifest.providerProfiles } } });
  if (manifest.media.length) await tx.media.deleteMany({ where: { id: { in: manifest.media } } });
  if (manifest.pets.length) await tx.pet.deleteMany({ where: { id: { in: manifest.pets } } });
}

async function deleteDemoUsers(tx: Db, manifest: DemoManifest) {
  await tx.session.deleteMany({ where: { userId: { in: manifest.users } } });
  await tx.agentSession.deleteMany({ where: { ownerId: { in: manifest.users } } });
  await tx.user.deleteMany({
    where: { id: { in: manifest.users }, demoKey: { startsWith: `sample:${manifest.demoDatasetId}` } },
  });
}

const SAMPLE_TASKS = [
  {
    code: "FEED",
    title: "喂食",
    instruction: "按样例定量喂食 40g 干粮",
    requiredEvidence: ["SINGLE"],
    verificationQuestions: [] as string[],
  },
  {
    code: "OBSERVE",
    title: "观察",
    instruction: "记录样例观察文字",
    requiredEvidence: [] as string[],
    verificationQuestions: [] as string[],
  },
] as const;

export async function buildScenario(tx: Db, datasetId: string, scenario: DemoScenario, adminId: string) {
  const ownerId = `demo-owner-${datasetId}`;
  const sitterId = `demo-sitter-${datasetId}`;

  const owner = await tx.user.create({
    data: { id: ownerId, displayName: "演示主人（样例）", demoKey: `sample:${datasetId}:owner`, walletCents: SAMPLE_START_BALANCE },
  });
  const sitter = await tx.user.create({
    data: { id: sitterId, displayName: "演示宠托师（样例）", demoKey: `sample:${datasetId}:sitter` },
  });
  const provider = await tx.providerProfile.create({
    data: {
      userId: sitter.id,
      type: ProviderType.individual,
      serviceTypes: ["CAT_HOME_VISIT"],
      species: ["猫"],
      districts: [SAMPLE_DISTRICT],
      priceText: "45 元/次",
      bio: "样例宠托师（虚构）",
      status: ProviderStatus.approved,
      isExample: true,
      isListed: true,
      demoFlag: true,
    },
  });

  if (scenario === "EMPTY") {
    const emptyManifestValue = emptyManifest(scenario, datasetId, owner.id, null);
    emptyManifestValue.users.push(sitter.id);
    emptyManifestValue.providerProfiles.push(provider.id);
    return { ownerId: owner.id, providerUserId: sitter.id, manifest: emptyManifestValue };
  }

  const pet = await tx.pet.create({
    data: {
      id: `demo-pet-${datasetId}`,
      ownerId: owner.id,
      slug: `sample-pet-${datasetId}`,
      name: "样例猫",
      species: "猫",
      profile: toJson({ sample: true, bio: "样例档案，仅用于演示" }),
      publicPrefs: toJson({ isPublic: false }),
    },
  });

  const manifest = emptyManifest(scenario, datasetId, owner.id, pet.id);
  manifest.users.push(sitter.id);
  manifest.providerProfiles.push(provider.id);

  const hasVisit = ["IN_PROGRESS", "NEEDS_RESUBMISSION", "VERIFIED", "ACCEPTANCE_PENDING", "COMPLETED", "AFTERSALES"].includes(scenario);
  const providerAccepted = hasVisit || scenario === "CANCELLED";
  const orderStatus: OrderStatusV13 =
    scenario === "PROVIDER_PENDING"
      ? OrderStatusV13.PROVIDER_PENDING
      : scenario === "CANCELLED"
        ? OrderStatusV13.CANCELLED
        : scenario === "ACCEPTANCE_PENDING"
          ? OrderStatusV13.ACCEPTANCE_PENDING
          : scenario === "COMPLETED" || scenario === "AFTERSALES"
            ? OrderStatusV13.COMPLETED
            : OrderStatusV13.IN_PROGRESS;

  const order = await tx.order.create({
    data: {
      source: OrderSource.PLATFORM_MATCHED,
      requestId: `demo-dataset-${datasetId}`,
      ownerId: owner.id,
      petId: pet.id,
      providerId: providerAccepted ? provider.id : null,
      sitterId: providerAccepted ? sitter.id : null,
      serviceType: "CAT_HOME_VISIT",
      status: orderStatus,
      requestRaw: `演示数据集样例订单（${scenario}）`,
      requestParsed: toJson({ demoDatasetId: datasetId, sample: true, scenario }),
      district: SAMPLE_DISTRICT,
      addressRef: providerAccepted ? `demo-sample-address-${datasetId}` : null,
      serviceAddressSnapshot: toJson({ sample: true, city: SAMPLE_CITY, district: SAMPLE_DISTRICT, maskedDetail: "样例地址（不指向真实住址）" }),
      priceCents: SAMPLE_ORDER_PRICE,
      pricingSnapshot: toJson({ sample: true, quoteCents: SAMPLE_ORDER_PRICE }),
      ownerConfirmedAt: new Date(),
      providerConfirmedAt: providerAccepted ? new Date() : null,
      sourceLockedAt: new Date(),
    },
  });
  manifest.orders.push(order.id);

  const contractContent = {
    schemaVersion: "1.3",
    sample: true,
    summary: "样例照护方案",
    tasks: SAMPLE_TASKS.map((t) => ({
      code: t.code,
      title: t.title,
      instruction: t.instruction,
      requiredEvidence: t.requiredEvidence,
      verificationQuestions: t.verificationQuestions,
      subject: { petId: pet.id },
      checks: t.code === "FEED"
        ? [{ id: "FEED-PHOTO", capability: "PHOTO_CAPTURE", params: { role: "SINGLE", subject: "盛好的宠物食物" } }]
        : [],
    })),
  };
  const contractHash = canonicalContractHash(contractContent);
  const contract = await tx.careContractV13.create({
    data: {
      orderId: order.id,
      version: 1,
      content: toJson(contractContent),
      requiredEvidence: toJson(SAMPLE_TASKS.map((t) => t.requiredEvidence)),
      verificationQuestions: toJson([]),
      contractHash,
      approvalStatus: providerAccepted ? "ACTIVE" : "DRAFT",
      approvedByOwnerAt: providerAccepted ? new Date() : null,
      acceptedByProviderAt: providerAccepted ? new Date() : null,
    },
  });
  manifest.careContracts.push(contract.id);

  const event = await tx.orderEventV13.create({
    data: {
      orderId: order.id,
      eventType: FIXTURE_SUFFIX,
      actorId: adminId,
      payload: toJson({ sample: true, scenario, actorType: "ADMIN", adminId }),
      traceId: `tr_sample_${datasetId}`,
      idempotencyKey: `sample-create-${datasetId}`,
    },
  });
  manifest.orderEvents.push(event.id);

  if (!hasVisit) {
    return { ownerId: owner.id, providerUserId: sitter.id, manifest };
  }

  const visitStart = new Date(Date.now() - 5 * 60_000);
  const visitEnd = new Date(Date.now() + 55 * 60_000);
  const visit = await tx.visitV13.create({
    data: {
      orderId: order.id,
      sitterId: sitter.id,
      plannedStart: visitStart,
      plannedEnd: visitEnd,
      checkinState: "LOCATION_PLAUSIBLE",
      checkinAt: new Date(),
    },
  });
  manifest.visits.push(visit.id);

  const pendingTask = scenario === "IN_PROGRESS";
  const taskIds: string[] = [];
  for (const [i, t] of SAMPLE_TASKS.entries()) {
    const task = await tx.taskV13.create({
      data: {
        orderId: order.id,
        visitId: visit.id,
        contractVersion: 1,
        sequenceNo: i,
        code: t.code,
        subjectKey: pet.id,
        subjectName: pet.name,
        title: t.title,
        instruction: t.instruction,
        requiredEvidence: toJson(t.requiredEvidence),
        verificationQuestions: toJson([]),
        status: pendingTask ? TaskStatusV13.PENDING : TaskStatusV13.SUBMITTED,
        fulfillmentState: pendingTask ? FulfillmentStateV13.INSUFFICIENT : FulfillmentStateV13.SELF_REPORTED,
        submittedAt: pendingTask ? null : new Date(),
        submission: pendingTask ? undefined : toJson({ sample: true }),
      },
    });
    manifest.tasks.push(task.id);
    taskIds.push(task.id);
  }
  const feedTaskId = taskIds[0];

  if (scenario === "IN_PROGRESS" || scenario === "NEEDS_RESUBMISSION") {
    const issue = await tx.issueV13.create({
      data: {
        orderId: order.id,
        taskId: feedTaskId,
        type: scenario === "NEEDS_RESUBMISSION" ? "EVIDENCE_INSUFFICIENT" : "MISSING_EVIDENCE",
        severity: "MEDIUM",
        status: scenario === "IN_PROGRESS" ? IssueStatusV13.OPEN : IssueStatusV13.WAITING_RESUBMISSION,
        reason:
          scenario === "NEEDS_RESUBMISSION"
            ? "样例证据不足：现有样例照片不满足本任务核验要求，请按协议重新拍摄"
            : "样例：喂食缺少证据",
      },
    });
    manifest.issues.push(issue.id);
    const note = await tx.notificationV13.create({
      data: {
        userId: owner.id,
        orderId: order.id,
        issueId: issue.id,
        type: "EVIDENCE_FIX_REQUIRED",
        message: "样例工单：喂食缺少证据",
        traceId: `tr_sample_issue_${datasetId}`,
      },
    });
    manifest.notifications.push(note.id);
    return { ownerId: owner.id, providerUserId: sitter.id, manifest };
  }

  const stored = await storeSampleEvidence(datasetId);
  manifest.privateStorageKeys.push(stored.originalKey, stored.previewKey);

  const media = await tx.media.create({
    data: {
      petId: pet.id,
      ownerId: owner.id,
      storageKey: stored.originalKey,
      mimeType: SAMPLE_PHOTO_MIME,
      sizeBytes: stored.byteLength,
      visibility: "PRIVATE",
      exifSanitized: true,
    },
  });
  manifest.media.push(media.id);

  const evidence = await tx.evidenceV13.create({
    data: {
      orderId: order.id,
      visitId: visit.id,
      taskId: feedTaskId,
      uploaderId: sitter.id,
      idempotencyKey: `sample-evidence-${datasetId}-feed`,
      sourceState: "SUPPLEMENTAL_UPLOAD",
      evidenceRole: "SINGLE",
      originalObjectKey: stored.originalKey,
      previewObjectKey: stored.previewKey,
      sha256: stored.sha256,
      byteLength: stored.byteLength,
      capturedAt: new Date(),
      capturedAtSource: "SAMPLE_RULE",
    },
  });
  manifest.evidences.push(evidence.id);

  const feedVerification = await tx.verificationV13.create({
    data: {
      orderId: order.id,
      visitId: visit.id,
      taskId: feedTaskId,
      contractVersion: 1,
      evidenceIds: [evidence.id],
      ruleFindings: toJson(sampleRuleFindings(datasetId, feedTaskId)),
      fulfillmentState: FulfillmentStateV13.EVIDENCE_SUPPORTED,
      traceId: `tr_sample_verify_${datasetId}`,
    },
  });
  manifest.verifications.push(feedVerification.id);

  await tx.taskV13.update({
    where: { id: feedTaskId },
    data: { fulfillmentState: FulfillmentStateV13.EVIDENCE_SUPPORTED },
  });

  const observeTaskId = taskIds[1];
  const observeVerification = await tx.verificationV13.create({
    data: {
      orderId: order.id,
      visitId: visit.id,
      taskId: observeTaskId,
      contractVersion: 1,
      evidenceIds: [],
      ruleFindings: toJson(sampleRuleRecordOnly(datasetId, observeTaskId)),
      fulfillmentState: FulfillmentStateV13.HUMAN_CONFIRMED,
      reason: "样例人工确认（记录型任务，无图片证据）",
      traceId: `tr_sample_observe_${datasetId}`,
    },
  });
  manifest.verifications.push(observeVerification.id);
  await tx.taskV13.update({
    where: { id: observeTaskId },
    data: { fulfillmentState: FulfillmentStateV13.HUMAN_CONFIRMED },
  });
  const observeEvent = await tx.orderEventV13.create({
    data: {
      orderId: order.id,
      eventType: "OWNER_CONFIRMED_TASK",
      actorId: adminId,
      payload: toJson({ sample: true, taskId: observeTaskId, actorType: "ADMIN", note: "SAMPLE manual confirmation" }),
      traceId: `tr_sample_observe_event_${datasetId}`,
      idempotencyKey: `sample-observe-confirm-${datasetId}`,
    },
  });
  manifest.orderEvents.push(observeEvent.id);

  const reportScenario = scenario === "ACCEPTANCE_PENDING" || scenario === "COMPLETED" || scenario === "AFTERSALES";
  if (reportScenario) {
    const accepted = scenario === "COMPLETED" || scenario === "AFTERSALES";
    const reportStatus = accepted ? ReportStatusV13.ACCEPTED : ReportStatusV13.READY_FOR_REVIEW;
    const items = [
      {
        taskId: feedTaskId,
        evidenceIds: [evidence.id],
        verificationIds: [feedVerification.id],
        issueIds: [],
        fulfillmentState: "EVIDENCE_SUPPORTED",
      },
      {
        taskId: observeTaskId,
        evidenceIds: [],
        verificationIds: [observeVerification.id],
        issueIds: [],
        fulfillmentState: "HUMAN_CONFIRMED",
        note: "样例人工确认（记录型任务，无图片证据）",
      },
    ];
    const report = await tx.reportV13.create({
      data: {
        orderId: order.id,
        contractVersion: 1,
        status: reportStatus,
        acceptedBy: accepted ? owner.id : null,
        acceptedAt: accepted ? new Date() : null,
        snapshot: toJson({
          sample: true,
          datasetId,
          orderId: order.id,
          contractVersion: 1,
          contractHash,
          state: accepted ? "ACCEPTED" : "READY_FOR_REVIEW",
          items,
        }),
      },
    });
    manifest.reports.push(report.id);
  }

  if (scenario === "COMPLETED" || scenario === "AFTERSALES") {
    await tx.visitV13.update({
      where: { id: visit.id },
      data: { checkoutState: "LOCATION_PLAUSIBLE", checkoutAt: new Date() },
    });
    const platformFee = Math.round(SAMPLE_ORDER_PRICE * 0.1);
    const billing = await tx.billingEntryV13.create({
      data: {
        orderId: order.id,
        feeType: "PLATFORM_COMMISSION",
        grossAmountCents: SAMPLE_ORDER_PRICE,
        platformFeeCents: platformFee,
        providerShareCents: SAMPLE_ORDER_PRICE - platformFee,
        state: BillingStateV13.SIMULATED,
      },
    });
    manifest.billing.push(billing.id);

    const debit = await tx.walletEntry.create({
      data: {
        userId: owner.id,
        orderId: order.id,
        kind: "ORDER_PAYMENT",
        amountCents: -SAMPLE_ORDER_PRICE,
        balanceAfterCents: SAMPLE_START_BALANCE - SAMPLE_ORDER_PRICE,
        idempotencyKey: `sample-wallet-${datasetId}-order-payment`,
        simulated: true,
      },
    });
    manifest.walletEntries.push(debit.id);
    await tx.user.update({ where: { id: owner.id }, data: { walletCents: SAMPLE_START_BALANCE - SAMPLE_ORDER_PRICE } });
  }

  if (scenario === "AFTERSALES") {
    const complaint = await tx.complaint.create({
      data: {
        complaintNo: `SAMPLE-${datasetId}`,
        orderId: order.id,
        complainantUserId: owner.id,
        complainantRole: ComplaintPartyRole.OWNER,
        respondentUserId: sitter.id,
        category: "SERVICE_QUALITY",
        description: "样例投诉：喂养记录描述与预期不一致（SAMPLE_RULE）",
        mediaIds: toJson([]),
        requestedResolution: "样例：仅用于演示售后流程，无真实退款",
        status: ComplaintStatus.SUBMITTED,
        acceptDueAt: new Date(Date.now() + 24 * 3600 * 1000),
        createRequestId: `sample-complaint-${datasetId}`,
      },
    });
    manifest.complaints.push(complaint.id);
    const message = await tx.complaintMessage.create({
      data: {
        complaintId: complaint.id,
        senderType: "COMPLAINANT",
        senderId: owner.id,
        body: "样例投诉内容（SAMPLE_SCENARIO_CREATED）",
        mediaIds: toJson([]),
        internal: false,
        idempotencyKey: `sample-complaint-${datasetId}`,
      },
    });
    manifest.complaintMessages.push(message.id);
  }

  return { ownerId: owner.id, providerUserId: sitter.id, manifest };
}

/** Counts and an expiring receipt; raw rows stay private until explicitly confirmed. */
export async function previewUsedDemoReset(admin: AdminIdentity, id: string, requestKey: string) {
  assertSuper(admin);
  return prisma.$transaction(async tx => {
    await acquireDatasetLock(tx, id);
    const graph = await collectOwnedGraph(tx, id, admin.id);
    const key = `demo-used-preview:${id}:${requestKey}`;
    const prior = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: key } });
    const input = { datasetId: id, fingerprint: graph.fingerprint };
    if (prior && (prior.createdByAdminId !== admin.id || digestPayload(prior.input) !== digestPayload(input))) throw new AdminAuthError("FORBIDDEN", "预览内容已变化，请重新分析", 409);
    const counts = Object.fromEntries(Object.entries(graph.buckets).map(([name, ids]) => [name, ids.length]));
    const receipt = prior ?? await tx.dataMaintenanceJob.create({ data: { kind: "DEMO_USED_PREVIEW", status: "PREVIEW", createdByAdminId: admin.id, requestKey: key, input: toJson(input), preview: toJson({ counts, blocked: graph.blocked }), expiresAt: new Date(Date.now() + 10 * 60000) } });
    return { previewJobId: receipt.id, counts, blocked: graph.blocked, expiresAt: receipt.expiresAt, sample: true as const };
  }, { timeout: 30000 });
}

export async function dispatchDemoAction(
  admin: AdminIdentity,
  id: string,
  body: {
    action: "preview" | "preview-used" | "reset" | "restore";
    scenario?: DemoScenario;
    requestKey: string;
    expectedRevision?: number;
    jobId?: string;
    previewJobId?: string;
  },
) {
  assertSuper(admin);
  switch (body.action) {
    case "preview-used": return previewUsedDemoReset(admin, id, body.requestKey);
    case "preview": {
      const preview = await previewDemoReset(admin, id);
      return { preview, sample: true as const };
    }
    case "reset": {
      if (!body.scenario) throw new AdminAuthError("FORBIDDEN", "缺少重置场景", 400);
      if (typeof body.expectedRevision !== "number") {
        throw new AdminAuthError("FORBIDDEN", "缺少 expectedRevision", 400);
      }
      const result = await resetDemoDataSet(admin, id, {
        scenario: body.scenario,
        previewJobId: body.previewJobId,
        requestKey: body.requestKey,
        expectedRevision: body.expectedRevision,
      });
      return {
        jobId: result.jobId,
        reused: result.reused,
        datasetId: result.dataset.id,
        scenario: result.dataset.scenario,
        revision: result.dataset.revision,
        sample: true as const,
      };
    }
    case "restore": {
      if (!body.jobId) throw new AdminAuthError("FORBIDDEN", "缺少备份任务编号", 400);
      if (typeof body.expectedRevision !== "number") {
        throw new AdminAuthError("FORBIDDEN", "缺少 expectedRevision", 400);
      }
      const result = await restoreDemoDataSet(admin, id, {
        jobId: body.jobId,
        requestKey: body.requestKey,
        expectedRevision: body.expectedRevision,
      });
      return {
        jobId: result.jobId,
        reused: result.reused,
        datasetId: result.dataset.id,
        scenario: result.dataset.scenario,
        revision: result.dataset.revision,
        sample: true as const,
      };
    }
  }
}
