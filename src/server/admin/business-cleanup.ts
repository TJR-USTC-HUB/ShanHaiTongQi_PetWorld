import { createHash, createHmac } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { recordAdminAction } from "@/server/admin/audit";
import { restoreOwnedRows, type ScopeRow } from "@/server/admin/demo-cleanup-scope";

type Tx = Prisma.TransactionClient;

export interface CleanupActor {
  id: string;
  role: "SUPER";
}

export type CleanupScope =
  | "orders"
  | "conversations"
  | "users"
  | "providers"
  | "provider-applications"
  | "postcards"
  | "moments"
  | "voices"
  | "pocket-assets"
  | "pocket-twins"
  | "media"
  | "provider-documents";

const SCOPES: readonly CleanupScope[] = [
  "orders",
  "conversations",
  "users",
  "providers",
  "provider-applications",
  "postcards",
  "moments",
  "voices",
  "pocket-assets",
  "pocket-twins",
  "media",
  "provider-documents",
];

/** Human-facing target type per scope, used for audit records. */
const SCOPE_TARGET_TYPE: Record<CleanupScope, string> = {
  orders: "Order",
  conversations: "AgentSession",
  users: "User",
  providers: "ProviderProfile",
  "provider-applications": "ProviderApplication",
  postcards: "PetCarePostcard",
  moments: "PetMomentSticker",
  voices: "PetVoiceClip",
  "pocket-assets": "PetPocketAsset",
  "pocket-twins": "PetPocketTwin",
  media: "Media",
  "provider-documents": "ProviderDocument",
};

function scopeTargetType(scope: CleanupScope): string {
  return SCOPE_TARGET_TYPE[scope];
}

export function isBusinessCleanupScope(resourceKey: string): resourceKey is CleanupScope {
  return (SCOPES as readonly string[]).includes(resourceKey);
}

interface DomainDelegate {
  findUnique(args: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  findMany(args: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  count(args: Record<string, unknown>): Promise<number>;
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  delete(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  update(args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

function txDelegate(tx: Tx, model: string): DomainDelegate {
  const raw = (tx as unknown as Record<string, unknown>)[model];
  if (!raw || typeof raw !== "object") {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", `暂不支持维护 ${model}`, 400);
  }
  return raw as DomainDelegate;
}

function dmmfModel(modelName: string) {
  const found = Prisma.dmmf.datamodel.models.find((m) => m.name.toLowerCase() === modelName.toLowerCase());
  if (!found) throw new V5ApiError("RESOURCE_UNSUPPORTED", "未知数据模型", 400);
  return found;
}

/* ------------------------------------------------------------------ */
/* Fingerprints and stable serialization                              */
/* ------------------------------------------------------------------ */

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
  return createHmac("sha256", "business-cleanup").update(stableStringify(value)).digest("hex");
}

function previewToken(jobId: string, fingerprint: string): string {
  return createHmac("sha256", "business-preview").update(`${jobId}:${fingerprint}`).digest("hex");
}

function tokensEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function graphHash(rows: ScopeRow[]): string {
  const ordered = [...rows].map((row) => `${row.model}:${String(row.data.id)}:${stableStringify(row.data)}`).sort();
  return createHash("sha256").update(ordered.join("\n")).digest("hex");
}

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

async function requireSuper(actor: CleanupActor): Promise<string> {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  if (actor.role !== "SUPER") throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  const admin = await prisma.adminAccount.findUnique({ where: { id: actor.id }, select: { role: true, status: true } });
  if (!admin || admin.role !== "SUPER" || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return actor.id;
}

/* ------------------------------------------------------------------ */
/* Relation metadata                                                  */
/* ------------------------------------------------------------------ */

interface Blocker {
  model: string;
  count: number;
  sampleIds: string[];
  reason: string;
}

/** Child-first ordering for delete; parent-first for restore. */
function orderRows(rows: ScopeRow[], mode: "delete" | "restore"): ScopeRow[] {
  const pending = new Map<string, ScopeRow>(rows.map((row) => [`${row.model}:${String(row.data.id)}`, row]));
  const parentsOf = new Map<string, Set<string>>();
  for (const row of rows) {
    const model = dmmfModel(row.model);
    for (const field of model.fields) {
      if (field.kind !== "object") continue;
      const fromFields = field.relationFromFields ?? [];
      const toFields = field.relationToFields ?? [];
      if (fromFields.length === 0) continue;
      // Is any field a pointer into another row in this graph?
      for (let i = 0; i < fromFields.length; i += 1) {
        const fromVal = row.data[fromFields[i]];
        if (fromVal === null || fromVal === undefined) continue;
        const toCol = toFields[i];
        if (!toCol) continue;
        const parentKey = `${field.type}:${String(fromVal)}`;
        if (!parentsOf.has(`${row.model}:${String(row.data.id)}`)) {
          parentsOf.set(`${row.model}:${String(row.data.id)}`, new Set());
        }
        parentsOf.get(`${row.model}:${String(row.data.id)}`)!.add(parentKey);
      }
    }
  }
  const remaining = new Set(pending.keys());
  const result: ScopeRow[] = [];
  let guard = 0;
  while (remaining.size > 0) {
    if (guard++ > rows.length + 1) {
      throw new V5ApiError("SCOPE_CYCLE", "存在循环关联，未执行操作", 409);
    }
    let removed = 0;
    for (const key of [...remaining]) {
      const parents = parentsOf.get(key) ?? new Set<string>();
      const hasPendingParent = [...parents].some((parentKey) => remaining.has(parentKey));
      const isParent = [...remaining].some((otherKey) => (parentsOf.get(otherKey) ?? new Set<string>()).has(key));
      if (mode === "delete") {
        // Child-first: a row may only be deleted once no remaining row still
        // depends on it. hasPendingParent means this row points at a parent that
        // is still pending; the opposite (this row is still referenced) is what
        // must block a delete.
        if (isParent) continue;
      } else {
        // Parent-first: a row may only be restored once its referenced parent
        // rows are already restored.
        if (hasPendingParent) continue;
      }
      const row = pending.get(key)!;
      result.push(row);
      remaining.delete(key);
      removed += 1;
    }
    if (removed === 0) {
      throw new V5ApiError("SCOPE_CYCLE", "存在循环关联，未执行操作", 409);
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Generic soft-reference inspection                                  */
/* ------------------------------------------------------------------ */

/**
 * Every non-FK soft reference we have audited and know how to inspect. Each
 * entry maps to a model+field and how the pointer(s) live inside that field.
 * Anything NOT in this list that still points at a row being deleted is treated
 * as an unknown shared reference and blocks the operation.
 */
interface SoftRefSpec {
  model: string;
  delegate: string;
  /** Column holding the pointer value(s). */
  field: string;
  /** `scalar` = string column, `scalarArray` = String[] column, `json` = JSON column of ids. */
  shape: "scalar" | "scalarArray" | "json";
  /** Field that makes the referencing row itself a candidate for cascade deletion. */
  belongsToModel?: string;
}

/* ------------------------------------------------------------------ */
/* Model classifications                                              */
/* ------------------------------------------------------------------ */

/**
 * Soft reference specs for pocket/media/provider scopes. Each spec describes
 * an audited column that can point at a row we might delete. Anything not
 * listed is still caught by the generic DMMF inbound-FK audit in
 * collectGenericGraph (blocking on any non-whitelisted inbound FK).
 */
const POCKET_SOFT_REFS: readonly SoftRefSpec[] = [
  { model: "PetCarePostcard", delegate: "petCarePostcard", field: "assetIds", shape: "json" },
  { model: "PetMomentSticker", delegate: "petMomentSticker", field: "posterAssetId", shape: "scalar" },
  { model: "PetMomentSticker", delegate: "petMomentSticker", field: "motionAssetId", shape: "scalar" },
  { model: "PetMomentSticker", delegate: "petMomentSticker", field: "exportAssetId", shape: "scalar" },
  { model: "PetMomentSticker", delegate: "petMomentSticker", field: "sourceAssetIds", shape: "scalarArray" },
  { model: "PetVoiceClip", delegate: "petVoiceClip", field: "assetId", shape: "scalar" },
  { model: "PetVoiceClip", delegate: "petVoiceClip", field: "sourceAssetId", shape: "scalar" },
  { model: "PetPocketAsset", delegate: "petPocketAsset", field: "sourceAssetId", shape: "scalar" },
  { model: "Media", delegate: "media", field: "id", shape: "scalar" },
  // 真实软引用：Pet.avatarMediaId 指向 Media。删除 Media 时必须阻断。
  { model: "Pet", delegate: "pet", field: "avatarMediaId", shape: "scalar" },
  // 真实软引用：ProviderApplication.healthReportMediaId 指向 Media（体检报告）。
  { model: "ProviderApplication", delegate: "providerApplication", field: "healthReportMediaId", shape: "scalar" },
  // 旧版 Visit.mediaIds 为 String[]：Array 列用 hasSome 命中。
  { model: "Visit", delegate: "visit", field: "mediaIds", shape: "scalarArray" },
  // 社区动态 Post.mediaIds 为 String[]。
  { model: "Post", delegate: "post", field: "mediaIds", shape: "scalarArray" },
];

/** JSON-array soft reference columns to scan for pocket/media assets. */
const POCKET_JSON_ARRAY_REFS: ReadonlyArray<{ model: string; field: string }> = [
  { model: "PetCarePostcard", field: "assetIds" },
  { model: "PetMomentSticker", field: "sourceAssetIds" },
];

/** JSON 列（Json 类型，存 id 数组）的 Media 软引用扫描表。 */
const MEDIA_JSON_ARRAY_REFS: ReadonlyArray<{ model: string; field: string }> = [
  { model: "Complaint", field: "mediaIds" },
  { model: "ComplaintMessage", field: "mediaIds" },
];

/** Twin-private child models that cascade with the whole twin graph. */
const TWIN_PRIVATE_MODELS: readonly string[] = [
  "PetPocketAsset",
  "PetMomentSticker",
  "PetVoiceClip",
  "PetCarePostcard",
  "PetKeepsakeLetter",
  "PetPocketMessage",
  "PetPocketJob",
];

/** Postcard-private children that cascade with a postcard. */
const POSTCARD_PRIVATE_MODELS: readonly string[] = ["PetMomentSticker", "PetVoiceClip"];

/** Order-private children eligible to be cascade-deleted. */
const ORDER_CASCADE_MODELS = new Set<string>([
  "CareContractV13",
  "VisitV13",
  "TaskV13",
  "CaptureTokenV13",
  "EvidenceV13",
  "VisitTrackPointV13",
  "IssueV13",
  "OrderEventV13",
  "ReportV13",
  "BillingEntryV13",
  "VerificationV13",
  "NotificationV13",
  "AgentInteraction",
  "AgentToolCall",
  "AgentRun",
  "OrderAgentContext",
  "Complaint",
  "ComplaintMessage",
  "OrderViewPreference",
  "OrderCancellationRequest",
  "AgentSession",
  "AgentMessage",
]);

/** Order-linked financial rows we never delete: detach orderId and remember. */
const ORDER_FINANCIAL_MODELS = new Set<string>(["WalletEntry"]);

/** Columns that must be nulled to safely detach an order scalar FK. */
const ORDER_SCALAR_DETACH_PATHS: Record<string, string[]> = {
  OrderCancellationRequest: ["orderId"],
  AgentSession: ["orderId"],
  WalletEntry: ["orderId"],
};

/**
 * Audited, explicit scalar detach paths for the newer scopes. Only fields that
 * hold a plain scalar pointer (never an immutable money value) may be nulled
 * during delete; the original value is preserved in the job backup for restore.
 */
const CONTROLLED_DETACH_PATHS: Record<string, string[]> = {
  ...ORDER_SCALAR_DETACH_PATHS,
  // PetPocketTwin.activeStickerId is a soft pointer at a sticker; when the
  // pointed-at sticker is deleted we clear it (backed up) instead of cascading.
  PetPocketTwin: ["activeStickerId"],
};

/**
 * Detach fingerprints recorded at delete time and re-validated at restore.
 * Restore only re-applies a detach when the current column value is still the
 * value we wrote (null) — never overwriting a user's newer choice.
 */
type DetachEntry = { model: string; id: string; data: Record<string, unknown> };

/* ------------------------------------------------------------------ */
/* Generic pocket / provider graph collection                         */
/* ------------------------------------------------------------------ */

/**
 * The 25-scope generic collector. It follows ONLY whitelisted private FK
 * relations (child models listed per scope) and audited soft references, and
 * never climbs into shared parent entities. Any inbound reference that is not
 * understood is recorded as a blocker so the operation cannot silently orphan
 * shared data.
 */
interface GenericGraph {
  targetId: string;
  rows: ScopeRow[];
  detach: DetachEntry[];
  blockers: Blocker[];
  retained: Array<{ model: string; count: number; note: string }>;
}

function emptyGeneric(targetId: string): GenericGraph {
  return { targetId, rows: [], detach: [], blockers: [], retained: [] };
}

/**
 * Generic DMMF inbound-FK audit. For each row in `rows`, find every model whose
 * relation fields point INTO that row via a real DB foreign key. Any inbound FK
 * row not in `inGraph` is a hard blocker so a manual delete cannot trip an
 * un-audited ON DELETE CASCADE after the CAS preview.
 */
async function auditInboundForeignKeys(
  db: Tx,
  rows: ScopeRow[],
  inGraph: Set<string>,
): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  const byModel = new Map<string, Map<string, Record<string, unknown>>>();
  for (const row of rows) {
    const ids = byModel.get(row.model) ?? new Map<string, Record<string, unknown>>();
    ids.set(String(row.data.id), row.data);
    byModel.set(row.model, ids);
  }
  for (const [parentModel, idMap] of byModel) {
    const ids = [...idMap.keys()];
    if (ids.length === 0) continue;
    for (const model of Prisma.dmmf.datamodel.models) {
      for (const field of model.fields) {
        if (field.kind !== "object") continue;
        if (field.type !== parentModel) continue;
        const fromFields = field.relationFromFields ?? [];
        const toFields = field.relationToFields ?? [];
        if (fromFields.length === 0 || toFields.length !== fromFields.length) continue;
        const where: Record<string, unknown> = {};
        let resolvable = true;
        for (let i = 0; i < fromFields.length; i += 1) {
          const fk = fromFields[i];
          const parentCol = toFields[i];
          if (!fk || !parentCol) { resolvable = false; break; }
          where[fk] = { in: ids };
        }
        if (!resolvable) continue;
        let referencing: Array<Record<string, unknown>>;
        try {
          referencing = await txDelegate(db, delegateName(model.name)).findMany({ where, select: { id: true } });
        } catch {
          // Model has no delegate exposed in the tx client; treat as un-auditable
          // shared reference and block rather than risk an ON DELETE CASCADE.
          blockers.push({
            model: `${model.name}->${parentModel}`,
            count: ids.length,
            sampleIds: ids.slice(0, 5),
            reason: `${model.name} 可能通过数据库外键引用待删除记录，无法自动审计，需人工确认`,
          });
          continue;
        }
        const outside = referencing
          .map((r) => String(r.id))
          .filter((id) => !inGraph.has(rowKey(model.name, id)));
        if (outside.length > 0) {
          blockers.push({
            model: `${model.name}->${parentModel}`,
            count: outside.length,
            sampleIds: outside.slice(0, 5),
            reason: `${model.name} 仍通过外键引用待删除的 ${parentModel}，需先解除关联`,
          });
        }
      }
    }
  }
  return blockers;
}

/**
 * Top-level generic collect used by the pocket / provider scopes. It builds
 * the row set, then runs inbound-FK and soft-ref audits and, finally, records
 * the retained note for whatever we keep by design.
 */
async function finalizeGeneric(
  db: Tx,
  graph: GenericGraph,
  softSpecs: readonly SoftRefSpec[],
  jsonArraySpecs: ReadonlyArray<{ model: string; field: string }>,
): Promise<GenericGraph> {
  if (graph.blockers.length > 0) {
    // Still run FK audit so the caller sees every restriction at once.
    const inGraph = new Set(graph.rows.map((r) => rowKey(r.model, r.data.id)));
    const fkBlockers = await auditInboundForeignKeys(db, graph.rows, inGraph);
    graph.blockers.push(...fkBlockers);
    return graph;
  }
  const inGraph = new Set(graph.rows.map((r) => rowKey(r.model, r.data.id)));
  const fkBlockers = await auditInboundForeignKeys(db, graph.rows, inGraph);
  graph.blockers.push(...fkBlockers);

  const targetIdsByModel = new Map<string, Set<string>>();
  for (const row of graph.rows) {
    const set = targetIdsByModel.get(row.model) ?? new Set<string>();
    set.add(String(row.data.id));
    targetIdsByModel.set(row.model, set);
  }
  for (const spec of softSpecs) {
    const ids = targetIdsByModel.get(spec.model === "Media" ? "Media" : spec.model);
    void ids;
  }
  // Asset soft refs: collect all PetPocketAsset ids in graph, scan every soft spec.
  const assetIds = targetIdsByModel.get("PetPocketAsset") ?? new Set<string>();
  if (assetIds.size > 0) {
    const refs = await inspectSoftRefs(db, softSpecs.filter((s) => s.model !== "Media"), "PetPocketAsset", assetIds, inGraph);
    graph.blockers.push(...refs);
    for (const spec of jsonArraySpecs) {
      const blocker = await inspectJsonArrayRefs(db, spec.model, spec.field, assetIds, inGraph);
      if (blocker) graph.blockers.push(blocker);
    }
  }
  const mediaIds = targetIdsByModel.get("Media") ?? new Set<string>();
  if (mediaIds.size > 0) {
    const mediaRefs = await inspectSoftRefs(
      db,
      [
        { model: "PetPocketAsset", delegate: "petPocketAsset", field: "sourceRefId", shape: "scalar" },
        // Pet.avatarMediaId / ProviderApplication.healthReportMediaId / Visit.mediaIds / Post.mediaIds
        { model: "Pet", delegate: "pet", field: "avatarMediaId", shape: "scalar" },
        { model: "ProviderApplication", delegate: "providerApplication", field: "healthReportMediaId", shape: "scalar" },
        { model: "Visit", delegate: "visit", field: "mediaIds", shape: "scalarArray" },
        { model: "Post", delegate: "post", field: "mediaIds", shape: "scalarArray" },
      ],
      "Media",
      mediaIds,
      inGraph,
    );
    graph.blockers.push(...mediaRefs);
    // Complaint.mediaIds / ComplaintMessage.mediaIds 为 Json 列 id 数组。
    for (const spec of MEDIA_JSON_ARRAY_REFS) {
      const blocker = await inspectJsonArrayRefs(db, spec.model, spec.field, mediaIds, inGraph);
      if (blocker) graph.blockers.push(blocker);
    }
  }
  return graph;
}

/** Reject a delete when the target row has an in-flight media/pocket job. */
async function assertNoRunningJobs(db: Tx, twinId: string | null, note: string): Promise<Blocker | null> {
  if (!twinId) return null;
  const running = await txDelegate(db, "petPocketJob").findMany({
    where: { twinId, status: { in: ["QUEUED", "RUNNING", "PROCESSING"] } },
    select: { id: true },
  });
  if (running.length === 0) return null;
  return {
    model: "PetPocketJob",
    count: running.length,
    sampleIds: running.slice(0, 5).map((r) => String(r.id)),
    reason: note,
  };
}

function delegateName(model: string): string {
  return model[0].toLowerCase() + model.slice(1);
}

function rowKey(model: string, id: unknown): string {
  return `${model}:${String(id)}`;
}

/**
 * Collect a pocket sub-graph. `privateModels` lists the child models reachable
 * only through this twin/postcard (whitelisted). The target row itself must
 * exist; if not we 404. Soft references out of the graph (e.g. a shared asset
 * also referenced by another postcard) are surfaced via inspectSoftRefs.
 */
async function collectPocketChildren(
  db: Tx,
  parentModel: string,
  parentRow: Record<string, unknown>,
  privateModels: readonly string[],
): Promise<ScopeRow[]> {
  const out: ScopeRow[] = [];
  const parentId = String(parentRow.id);
  for (const childModel of privateModels) {
    const model = dmmfModel(childModel);
    // Find the single relation field on childModel pointing at parentModel.
    const rel = model.fields.find((f) => f.kind === "object" && f.type === parentModel && (f.relationFromFields?.length ?? 0) > 0);
    if (!rel) throw new V5ApiError("RESOURCE_UNSUPPORTED", `缺少 ${childModel}->${parentModel} 关联`, 400);
    const fromField = rel.relationFromFields![0];
    const del = txDelegate(db, delegateName(childModel));
    const found = await del.findMany({ where: { [fromField]: parentId } });
    for (const row of found) out.push({ model: childModel, data: row });
    void parentId;
  }
  return out;
}

/**
 * Inspect audited soft references pointing INTO `ids` for the given model(s).
 * Returns blockers for each referencing site that is outside the delete set.
 * `inGraph` is a set of rowKey values that will themselves be deleted, so a
 * reference coming from a row that is also being deleted is not a blocker.
 */
async function inspectSoftRefs(
  db: Tx,
  specs: readonly SoftRefSpec[],
  targetModel: string,
  targetIds: Set<string>,
  inGraph: Set<string>,
): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  if (targetIds.size === 0) return blockers;
  for (const spec of specs) {
    if (spec.shape === "json") continue; // JSON id arrays handled by caller over known shapes.
    const del = txDelegate(db, spec.delegate);
    const ids = [...targetIds];
    const where = spec.shape === "scalarArray" ? { [spec.field]: { hasSome: ids } } : { [spec.field]: { in: ids } };
    const referencing = await del.findMany({ where, select: { id: true, [spec.field]: true } });
    const outside: string[] = [];
    for (const row of referencing) {
      if (inGraph.has(rowKey(spec.model, row.id))) continue;
      outside.push(String(row.id));
    }
    if (outside.length > 0) {
      blockers.push({
        model: `${spec.model}.${spec.field}`,
        count: outside.length,
        sampleIds: outside.slice(0, 5),
        reason: `${spec.model}.${spec.field} 仍被 ${targetModel} 以外的记录引用，需先解除共享引用`,
      });
    }
  }
  return blockers;
}

/**
 * Inspect JSON-array soft references (postcard.assetIds, sticker.sourceAssetIds,
 * complaint.mediaIds etc.) by scanning the referencing model rows and checking
 * whether any of their id arrays intersect the delete set.
 */
async function inspectJsonArrayRefs(
  db: Tx,
  model: string,
  field: string,
  targetIds: Set<string>,
  inGraph: Set<string>,
): Promise<Blocker | null> {
  if (targetIds.size === 0) return null;
  const del = txDelegate(db, delegateName(model));
  const rows = await del.findMany({ select: { id: true, [field]: true } });
  const hits: string[] = [];
  for (const row of rows) {
    if (inGraph.has(rowKey(model, row.id))) continue;
    const raw = row[field];
    if (!Array.isArray(raw)) continue;
    if (raw.some((v) => typeof v === "string" && targetIds.has(v))) hits.push(String(row.id));
  }
  if (hits.length === 0) return null;
  return {
    model: `${model}.${field}`,
    count: hits.length,
    sampleIds: hits.slice(0, 5),
    reason: `${model}.${field} 仍引用待删除资源，需先解除共享引用`,
  };
}


/* ------------------------------------------------------------------ */
/* Order graph collection                                             */
/* ------------------------------------------------------------------ */

interface OrderGraph {
  orderId: string;
  rows: ScopeRow[];
  detach: Array<{ model: string; id: string; data: Record<string, unknown> }>;
  blockers: Blocker[];
}

/** Discover every child row referencing the order by scanning DMMF relation
 * fields whose type is `Order`. Only model names in ORDER_CASCADE_MODELS are
 * followed recursively; finance models are recorded as detach-not-delete. */
async function collectOrderGraph(db: Tx, orderId: string): Promise<OrderGraph> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) throw new V5ApiError("NOT_FOUND", "订单不存在", 404);

  const blockers: Blocker[] = [];
  const rows: ScopeRow[] = [{ model: "Order", data: order as unknown as Record<string, unknown> }];
  const detach: OrderGraph["detach"] = [];

  const ALLOWED_ORDER_TERMINAL = new Set<string>(["COMPLETED", "ARCHIVED", "CANCELLED"]);
  if (!ALLOWED_ORDER_TERMINAL.has(String(order.status))) {
    blockers.push({
      model: "Order.status",
      count: 1,
      sampleIds: [String(order.id)],
      reason: `订单未处于终态（当前 ${String(order.status)}），请先完成或取消后再清理`,
    });
  }

  if (order.paidPaymentId) {
    blockers.push({ model: "Order.paidPaymentId", count: 1, sampleIds: [String(order.paidPaymentId)], reason: "订单存在真实支付单，禁止在此清理" });
  }

  // Non-FK service history: PetEvent(refType='Order', refId=orderId) leaves a
  // dangling reference if the order is deleted. Only rows for this exact order
  // are in scope; the same pet's PetEvent history for other orders is untouched.
  const petEventRows = await db.petEvent.findMany({ where: { refType: "Order", refId: orderId } });
  for (const event of petEventRows) {
    rows.push({ model: "PetEvent", data: event as unknown as Record<string, unknown> });
  }
  // Any other refType pointing at the order is an unknown shared reference and
  // must safely block deletion until a human decides.
  const otherRefEvents = await db.petEvent.findMany({
    where: { refId: orderId, refType: { not: "Order" } },
  });
  if (otherRefEvents.length > 0) {
    blockers.push({
      model: "PetEvent(refType!=Order)",
      count: otherRefEvents.length,
      sampleIds: otherRefEvents.slice(0, 5).map((r) => String(r.id)),
      reason: "存在未知共享引用（PetEvent 非订单类型指向本订单），需人工确认",
    });
  }

  const pending: Array<{ model: string; id: string }> = [];

  async function loadChildrenOf(parentModel: string, parentId: string, parentRow: Record<string, unknown>, depth: number): Promise<void> {
    if (depth > 32) throw new V5ApiError("SCOPE_CYCLE", "订单关联层级过深", 409);
    for (const model of Prisma.dmmf.datamodel.models) {
      for (const field of model.fields) {
        if (field.kind !== "object") continue;
        if (field.type !== parentModel) continue;
        const fromFields = field.relationFromFields ?? [];
        const toFields = field.relationToFields ?? [];
        if (fromFields.length === 0) continue;
        if (toFields.length !== fromFields.length) continue;
        const where: Record<string, unknown> = {};
        let resolvable = true;
        for (let i = 0; i < fromFields.length; i += 1) {
          const fk = fromFields[i];
          const parentCol = toFields[i];
          if (!fk || !parentCol) { resolvable = false; break; }
          const value = parentRow[parentCol];
          if (value === undefined || value === null) { resolvable = false; break; }
          where[fk] = value;
        }
        if (!resolvable) continue;
        const owned = ORDER_CASCADE_MODELS.has(model.name);
        const financial = ORDER_FINANCIAL_MODELS.has(model.name);
        const del = txDelegate(db, model.name[0].toLowerCase() + model.name.slice(1));
        const found = await del.findMany({ where });
        if (found.length === 0) continue;
        if (!owned && !financial) {
          blockers.push({
            model: model.name,
            count: found.length,
            sampleIds: found.map((r) => String(r.id)),
            reason: "该记录不属于订单私有子图，需人工迁移或保留",
          });
          continue;
        }
        if (financial) {
          for (const row of found) {
            detach.push({ model: model.name, id: String(row.id), data: row });
          }
          continue;
        }
        for (const row of found) {
          const id = String(row.id);
          if (rows.some((r) => r.model === model.name && String(r.data.id) === id)) continue;
          rows.push({ model: model.name, data: row });
          pending.push({ model: model.name, id });
        }
      }
    }
  }

  pending.push({ model: "Order", id: orderId });
  while (pending.length > 0) {
    const item = pending.shift()!;
    const entry = rows.find((r) => r.model === item.model && String(r.data.id) === item.id);
    if (!entry) continue;
    await loadChildrenOf(item.model, item.id, entry.data, 0);
  }

  // Soft references that point at this order but are NOT real FKs. The rows
  // that hold them are shared, order-derived content (postcards / pocket
  // assets) we deliberately do not cascade: deleting the order would leave a
  // dangling orderId/sourceOrderId. Surface a real blocker so operators first
  // clear the derived content, then retry the order deletion.
  const postcards = await db.petCarePostcard.findMany({
    where: { orderId },
    select: { id: true },
  });
  if (postcards.length > 0) {
    blockers.push({
      model: "PetCarePostcard.orderId",
      count: postcards.length,
      sampleIds: postcards.slice(0, 5).map((r) => String(r.id)),
      reason: "存在明信片通过 orderId 软引用该订单，删除订单会留下孤立来源，请先在明信片清理中删除相关明信片后再重试",
    });
  }
  const sourceAssets = await db.petPocketAsset.findMany({
    where: { sourceOrderId: orderId },
    select: { id: true },
  });
  if (sourceAssets.length > 0) {
    blockers.push({
      model: "PetPocketAsset.sourceOrderId",
      count: sourceAssets.length,
      sampleIds: sourceAssets.slice(0, 5).map((r) => String(r.id)),
      reason: "存在 Pocket 资产通过 sourceOrderId 软引用该订单，删除订单会留下孤立来源，请先在资产清理中删除相关资产后再重试",
    });
  }

  // Complaints: unresolved ones block deletion.
  for (const row of rows) {
    if (row.model === "Complaint") {
      const status = row.data.status;
      if (status !== "CLOSED" && status !== "WITHDRAWN") {
        blockers.push({ model: "Complaint", count: 1, sampleIds: [String(row.data.id)], reason: "存在未结投诉，请先结案" });
      }
    }
    if (row.model === "BillingEntryV13" && row.data.state !== "SIMULATED" && row.data.state !== "CANCELLED") {
      blockers.push({ model: "BillingEntryV13", count: 1, sampleIds: [String(row.data.id)], reason: "存在非模拟计费记录，禁止回滚" });
    }
  }

  return { orderId, rows, detach, blockers };
}

/* ------------------------------------------------------------------ */
/* Conversation graph collection                                      */
/* ------------------------------------------------------------------ */

interface ConversationGraph {
  sessionId: string;
  rows: ScopeRow[];
  blockers: Blocker[];
  linkedOrderId: string | null;
}

async function collectConversationGraph(db: Tx, sessionId: string): Promise<ConversationGraph> {
  const session = await db.agentSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new V5ApiError("NOT_FOUND", "会话不存在", 404);
  const blockers: Blocker[] = [];
  const rows: ScopeRow[] = [{ model: "AgentSession", data: session as unknown as Record<string, unknown> }];

  if (session.orderId) {
    // A conversation bound to an order is not deletable on its own; deletion must
    // go through the order-scoped cleanup so the whole order graph stays consistent.
    blockers.push({
      model: "AgentSession.orderId",
      count: 1,
      sampleIds: [sessionId],
      reason: `会话已绑定订单 ${session.orderId}，请通过订单整单清理入口删除，不能单独删除绑定会话`,
    });
    return { sessionId, rows: [], blockers, linkedOrderId: session.orderId };
  }

  const messages = await db.agentMessage.findMany({ where: { sessionId } });
  for (const message of messages) {
    rows.push({ model: "AgentMessage", data: message as unknown as Record<string, unknown> });
  }

  return { sessionId, rows, blockers, linkedOrderId: null };
}

/* ------------------------------------------------------------------ */
/* User graph (guarded narrow delete)                                 */
/* ------------------------------------------------------------------ */

interface UserGraph {
  userId: string;
  rows: ScopeRow[];
  blockers: Blocker[];
}

async function collectUserGraph(db: Tx, userId: string): Promise<UserGraph> {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) throw new V5ApiError("NOT_FOUND", "用户不存在", 404);
  const blockers: Blocker[] = [];

  if (user.role === "ADMIN") {
    blockers.push({ model: "User", count: 1, sampleIds: [userId], reason: "管理员账户不可删除" });
    return { userId, rows: [], blockers };
  }
  if (user.walletCents !== 0) {
    blockers.push({ model: "User.walletCents", count: 1, sampleIds: [userId], reason: "模拟余额非零，需先通过领域流程归零" });
  }

  const orderCount = await db.order.count({ where: { ownerId: userId } });
  if (orderCount > 0) blockers.push({ model: "Order", count: orderCount, sampleIds: [], reason: "存在关联订单，请先按整单清理入口删除" });

  const sitterOrderCount = await db.order.count({ where: { sitterId: userId } });
  if (sitterOrderCount > 0) blockers.push({ model: "Order(sitter)", count: sitterOrderCount, sampleIds: [], reason: "作为宠托师参与订单，需先解绑" });

  const petCount = await db.pet.count({ where: { ownerId: userId } });
  if (petCount > 0) blockers.push({ model: "Pet", count: petCount, sampleIds: [], reason: "存在关联宠物，请先在宠物管理删除" });

  const addressCount = await db.serviceAddress.count({ where: { ownerId: userId } });
  if (addressCount > 0) blockers.push({ model: "ServiceAddress", count: addressCount, sampleIds: [], reason: "存在关联地址，请先在地址管理删除" });

  const sessionCount = await db.agentSession.count({ where: { ownerId: userId } });
  if (sessionCount > 0) blockers.push({ model: "AgentSession", count: sessionCount, sampleIds: [], reason: "存在关联会话，请先在会话管理删除" });

  const walletEntryCount = await db.walletEntry.count({ where: { userId } });
  if (walletEntryCount > 0) blockers.push({ model: "WalletEntry", count: walletEntryCount, sampleIds: [], reason: "存在模拟余额流水，需先清理或转出" });

  const mediaCount = await db.media.count({ where: { ownerId: userId } });
  if (mediaCount > 0) blockers.push({ model: "Media", count: mediaCount, sampleIds: [], reason: "存在媒体文件，需先在上传流程中移除" });

  const notifCount = await db.notificationV13.count({ where: { userId } });
  if (notifCount > 0) blockers.push({ model: "NotificationV13", count: notifCount, sampleIds: [], reason: "存在通知记录，需先清理" });

  const interactionCount = await db.agentInteraction.count({ where: { actorId: userId } });
  if (interactionCount > 0) blockers.push({ model: "AgentInteraction", count: interactionCount, sampleIds: [], reason: "存在互动待办记录，需先处理" });

  const caretakerCount = await db.petCaretaker.count({ where: { userId } });
  if (caretakerCount > 0) blockers.push({ model: "PetCaretaker", count: caretakerCount, sampleIds: [], reason: "存在照顾者授权，需先解绑" });

  if (blockers.length > 0) return { userId, rows: [], blockers };

  return { userId, rows: [{ model: "User", data: user as unknown as Record<string, unknown> }], blockers };
}

/* ------------------------------------------------------------------ */
/* Preview / Execute / Restore                                        */
/* ------------------------------------------------------------------ */

const PREVIEW_TTL_MS = 5 * 60 * 1000;

export interface BusinessDeletePreview {
  previewId: string;
  fingerprint: string;
  expiresAt: string;
  affected: Array<{ model: string; count: number; sampleIds: string[] }>;
  restricted: boolean;
  blocked: Array<{ model: string; reason: string; count: number }>;
  retained: Array<{ model: string; count: number; note: string }>;
  expectedRevision: number;
  scope: CleanupScope;
  linkedOrderId?: string;
}

/** 首次预览时持久化到 job.preview 的安全公开快照：可重放、可审计，
 * 不含 backup 原件字节，也不含敏感 data 主体。 */
interface StoredPublicPreview {
  fingerprint: string;
  expiresAt: string;
  scope: CleanupScope;
  affected: Array<{ model: string; count: number; sampleIds: string[] }>;
  restricted: boolean;
  blocked: Array<{ model: string; reason: string; count: number }>;
  retained: Array<{ model: string; count: number; note: string }>;
  expectedRevision: number;
  linkedOrderId?: string;
}

export interface PreviewInput {
  reason?: string;
  idempotencyKey?: string;
}

function requireReason(reason: string | undefined): string {
  if (!reason || reason.trim().length < 3) throw new V5ApiError("REASON_REQUIRED", "必须填写变更原因", 400);
  return reason.trim();
}

function requireKey(key: string | undefined): string {
  if (!key || key.length < 4) throw new V5ApiError("IDEMPOTENCY_REQUIRED", "必须提供幂等键", 400);
  return key;
}

interface BusinessGraph {
  scope: CleanupScope;
  targetId: string;
  rows: ScopeRow[];
  detach: Array<{ model: string; id: string; data: Record<string, unknown> }>;
  blockers: Blocker[];
  retained: Array<{ model: string; count: number; note: string }>;
  linkedOrderId: string | null;
  revision: number;
}

/** Resolve the managed-record revision for an arbitrary scope (0 if none). */
async function scopeRevision(db: Tx, scope: CleanupScope, targetId: string): Promise<number> {
  const state = await db.managedRecordState.findUnique({
    where: { resource_recordId: { resource: scope, recordId: targetId } },
    select: { revision: true },
  });
  return state?.revision ?? 0;
}

async function targetDelegate(db: Tx, scope: CleanupScope) {
  switch (scope) {
    case "providers": return { model: "ProviderProfile", delegate: "providerProfile" };
    case "provider-applications": return { model: "ProviderApplication", delegate: "providerApplication" };
    case "postcards": return { model: "PetCarePostcard", delegate: "petCarePostcard" };
    case "moments": return { model: "PetMomentSticker", delegate: "petMomentSticker" };
    case "voices": return { model: "PetVoiceClip", delegate: "petVoiceClip" };
    case "pocket-assets": return { model: "PetPocketAsset", delegate: "petPocketAsset" };
    case "pocket-twins": return { model: "PetPocketTwin", delegate: "petPocketTwin" };
    case "media": return { model: "Media", delegate: "media" };
    case "provider-documents": return { model: "ProviderDocument", delegate: "providerDocument" };
    default: throw new V5ApiError("RESOURCE_UNSUPPORTED", "暂不支持维护该类型", 400);
  }
}

/** Build the detach backup entry for a twin pointer (activeStickerId). */
export type DetachBackupEntry = DetachEntry;

/**
 * Collect a twin/postcard/postcard-child/etc graph. `scope` selects the real
 * root model and the cascade policy.
 */
async function collectScopedGraph(db: Tx, scope: CleanupScope, targetId: string): Promise<GenericGraph> {
  const root = await targetDelegate(db, scope);
  const rootRow = await txDelegate(db, root.delegate).findUnique({ where: { id: targetId } });
  if (!rootRow) throw new V5ApiError("NOT_FOUND", `${root.model} 不存在`, 404);
  const graph = emptyGeneric(targetId);
  const detach: DetachEntry[] = [];
  const retained: GenericGraph["retained"] = [];

  if (scope === "postcards") {
    graph.rows.push({ model: "PetCarePostcard", data: rootRow });
    const children = await collectPocketChildren(db, "PetCarePostcard", rootRow, POSTCARD_PRIVATE_MODELS);
    for (const child of children) graph.rows.push(child);
    retained.push({ model: "PetPocketTwin", count: 1, note: "明信片删除不影响所属 Twin 本体" });
  }

  if (scope === "moments") {
    graph.rows.push({ model: "PetMomentSticker", data: rootRow });
    retained.push({ model: "PetCarePostcard", count: 1, note: "贴纸删除只删自身，明信片保留" });
    retained.push({ model: "PetPocketAsset", count: 0, note: "贴纸引用的资产保留；原文件不删" });
  }

  if (scope === "voices") {
    graph.rows.push({ model: "PetVoiceClip", data: rootRow });
    retained.push({ model: "PetCarePostcard", count: 1, note: "声音删除只删自身，明信片保留" });
    retained.push({ model: "PetPocketAsset", count: 0, note: "声音引用的资产保留；原文件不删" });
  }

  if (scope === "pocket-assets") {
    graph.rows.push({ model: "PetPocketAsset", data: rootRow });
    retained.push({ model: "PetPocketAsset", count: 0, note: "关联来源资产与导出资产保留；原文件不删" });
  }

  if (scope === "pocket-twins") {
    const twinRow = rootRow;
    // Twin whole graph: cascade twin-private children.
    graph.rows.push({ model: "PetPocketTwin", data: twinRow });
    const twinId = String(twinRow.id);
    const runningJobBlocker = await assertNoRunningJobs(
      db,
      twinId,
      "存在运行中的资产处理任务，请先等待后端任务完成或取消后再删除 Twin",
    );
    if (runningJobBlocker) graph.blockers.push(runningJobBlocker);
    for (const childModel of TWIN_PRIVATE_MODELS) {
      const del = txDelegate(db, delegateName(childModel));
      const found = await del.findMany({ where: { twinId } });
      for (const row of found) graph.rows.push({ model: childModel, data: row });
    }
    // activeStickerId soft pointer: clear + backup if it points at a sticker we delete.
    const activeStickerId = twinRow.activeStickerId;
    if (typeof activeStickerId === "string") {
      detach.push({ model: "PetPocketTwin", id: twinId, data: { activeStickerId } });
    }
    retained.push({
      model: "Pet/User/Order",
      count: 0,
      note: "Pet 本体、User 与关联 Order/证据全部保留，Twin 仅删独立伴生数据",
    });
    retained.push({ model: "PetPocketAsset", count: 0, note: "资产原文件不删；来源订单/证据保留" });
  }

  if (scope === "media") {
    graph.rows.push({ model: "Media", data: rootRow });
    retained.push({ model: "Media", count: 0, note: "磁盘原文件不删，仅删除引用记录" });
  }

  if (scope === "provider-documents") {
    // 真实服务把已生效资质写成 ACCEPTED；历史/旧数据可能是 APPROVED 或小写 approved。
    // 只要当前处于“已生效”状态，就必须先走审核撤回流程，绝不伪造状态迁移。
    const rawStatus = String(rootRow.status ?? "");
    const normalizedStatus = rawStatus.trim().toUpperCase();
    const isApprovedQualification = normalizedStatus === "ACCEPTED" || normalizedStatus === "APPROVED";
    const inApplication = typeof rootRow.applicationId === "string" && rootRow.applicationId.length > 0;
    if (isApprovedQualification) {
      graph.blockers.push({
        model: "ProviderDocument.status",
        count: 1,
        sampleIds: [targetId],
        reason: "已生效的 ProviderDocument 不能直接删除，请先在资质审核中撤回（撤回后原件留存）",
      });
      graph.rows.push({ model: "ProviderDocument", data: rootRow });
    } else if (inApplication) {
      // Supervised withdrawal of a non-approved document: real delete allowed.
      graph.rows.push({ model: "ProviderDocument", data: rootRow });
      retained.push({ model: "ProviderDocument", count: 0, note: "撤回文件保留磁盘原件，只删数据库引用" });
    } else {
      graph.rows.push({ model: "ProviderDocument", data: rootRow });
      retained.push({ model: "ProviderDocument", count: 0, note: "未生效且无外引用，可直接删除记录；磁盘原件保留" });
    }
  }

  if (scope === "providers") {
    graph.rows.push({ model: "ProviderProfile", data: rootRow });
    const providerId = targetId;
    const orderCount = await db.order.count({ where: { providerId } });
    if (orderCount > 0) {
      graph.blockers.push({
        model: "Order.providerId",
        count: orderCount,
        sampleIds: [],
        reason: `该 Provider 关联 ${orderCount} 个订单，无法直接删除；请先迁移/清理订单或保留 Provider`,
      });
    }
    const appCount = await db.providerApplication.count({ where: { profileId: providerId } });
    if (appCount > 0) {
      graph.blockers.push({
        model: "ProviderApplication.profileId",
        count: appCount,
        sampleIds: [],
        reason: "Provider 存在关联入驻申请，请先处理申请；已批准申请不能裸删",
      });
    }
    const docCount = await db.providerDocument.count({ where: { providerId } });
    if (docCount > 0) {
      graph.blockers.push({
        model: "ProviderDocument.providerId",
        count: docCount,
        sampleIds: [],
        reason: "Provider 存在关联资质文件，需先撤回或保留文档后再删除",
      });
    }
    retained.push({ model: "ProviderProfile", count: 1, note: "删除仅移除 ProviderProfile；已引用的订单/申请/资质应先解除" });
  }

  if (scope === "provider-applications") {
    graph.rows.push({ model: "ProviderApplication", data: rootRow });
    const status = String(rootRow.status ?? "").trim().toLowerCase();
    if (status !== "rejected") {
      graph.blockers.push({
        model: "ProviderApplication.status",
        count: 1,
        sampleIds: [targetId],
        reason: status === "approved"
          ? "已通过的宠托师申请不能删除，请走撤销/解绑流程"
          : "仅审核未通过的申请可删除；待审核与待补充请先做出不通过决定",
      });
    }
    const documents = await db.providerDocument.findMany({ where: { applicationId: targetId } });
    if (status === "rejected") {
      for (const doc of documents) graph.rows.push({ model: "ProviderDocument", data: doc as unknown as Record<string, unknown> });
    } else if (documents.length > 0) {
      graph.blockers.push({
        model: "ProviderDocument.applicationId",
        count: documents.length,
        sampleIds: [],
        reason: "申请存在关联资质文件，请先撤回相关 ProviderDocument 后再删除申请",
      });
    }
    const reviewLogs = await db.providerReviewLog.findMany({ where: { applicationId: targetId } });
    for (const log of reviewLogs) graph.rows.push({ model: "ProviderReviewLog", data: log as unknown as Record<string, unknown> });
    retained.push({
      model: "ProviderApplication",
      count: 1,
      note: "仅未通过申请允许可恢复删除；通过/待审请走审核决定",
    });
  }

  graph.detach = detach;
  graph.retained = retained;

  const softSpecs = scope === "pocket-twins" || scope === "pocket-assets" || scope === "moments" || scope === "voices" || scope === "postcards" || scope === "media"
    ? POCKET_SOFT_REFS
    : [];
  return finalizeGeneric(db, graph, softSpecs, POCKET_JSON_ARRAY_REFS);
}

async function collectGraph(db: Tx, scope: CleanupScope, targetId: string): Promise<BusinessGraph> {
  if (scope === "users") {
    // Users scope owns its own graph exclusively: it must never fall through to
    // the generic solver, which would wrongly 404 for real user records.
    const graph = await collectUserGraph(db, targetId);
    return {
      scope,
      targetId,
      rows: graph.rows,
      detach: [],
      blockers: graph.blockers,
      retained: [],
      linkedOrderId: null,
      revision: await scopeRevision(db, scope, targetId),
    };
  }
  if (scope === "orders") {
    const graph = await collectOrderGraph(db, targetId);
    const state = await db.managedRecordState.findUnique({
      where: { resource_recordId: { resource: "orders", recordId: targetId } },
      select: { revision: true },
    });
    const retained: BusinessGraph["retained"] = [];
    const walletKept = graph.detach.filter((entry) => entry.model === "WalletEntry");
    if (walletKept.length > 0) {
      retained.push({ model: "WalletEntry", count: walletKept.length, note: "模拟余额流水保留不动，仅断开订单关联，用户余额与金额不变" });
    }
    return {
      scope,
      targetId,
      rows: graph.rows,
      detach: graph.detach,
      blockers: graph.blockers,
      retained,
      linkedOrderId: null,
      revision: state?.revision ?? 0,
    };
  }
  if (scope === "conversations") {
    const graph = await collectConversationGraph(db, targetId);
    if (graph.linkedOrderId) {
      return {
        scope,
        targetId,
        rows: [],
        detach: [],
        blockers: graph.blockers,
        retained: [],
        linkedOrderId: graph.linkedOrderId,
        revision: 0,
      };
    }
    const state = await db.managedRecordState.findUnique({
      where: { resource_recordId: { resource: "conversations", recordId: targetId } },
      select: { revision: true },
    });
    return {
      scope,
      targetId,
      rows: graph.rows,
      detach: [],
      blockers: graph.blockers,
      retained: [],
      linkedOrderId: null,
      revision: state?.revision ?? 0,
    };
  }
  if (
    scope === "providers" ||
    scope === "provider-applications" ||
    scope === "postcards" ||
    scope === "moments" ||
    scope === "voices" ||
    scope === "pocket-assets" ||
    scope === "pocket-twins" ||
    scope === "media" ||
    scope === "provider-documents"
  ) {
    const graph = await collectScopedGraph(db, scope, targetId);
    return {
      scope,
      targetId,
      rows: graph.rows,
      detach: graph.detach,
      blockers: graph.blockers,
      retained: graph.retained,
      linkedOrderId: null,
      revision: await scopeRevision(db, scope, targetId),
    };
  }
  throw new V5ApiError("RESOURCE_UNSUPPORTED", "暂不支持清理该类型", 400);
}

function summarizeRows(rows: ScopeRow[]): Array<{ model: string; count: number; sampleIds: string[] }> {
  const map = new Map<string, { count: number; sampleIds: string[] }>();
  for (const row of rows) {
    const entry = map.get(row.model) ?? { count: 0, sampleIds: [] };
    entry.count += 1;
    if (entry.sampleIds.length < 5) entry.sampleIds.push(String(row.data.id));
    map.set(row.model, entry);
  }
  return [...map.entries()].map(([model, value]) => ({ model, count: value.count, sampleIds: value.sampleIds }));
}

function fingerprintGraph(graph: BusinessGraph): string {
  const hashes = graph.rows.map((row) => ({ model: row.model, id: String(row.data.id), hash: graphHash([row]) }));
  const detach = graph.detach.map((entry) => ({ model: entry.model, id: entry.id, hash: graphHash([{ model: entry.model, data: entry.data }]) }));
  return canonicalHash({ scope: graph.scope, targetId: graph.targetId, revision: graph.revision, hashes, detach });
}

function toAffected(rows: ScopeRow[]): Array<{ model: string; count: number; sampleIds: string[] }> {
  return summarizeRows(rows);
}

export async function previewBusinessDelete(
  actor: CleanupActor,
  scope: CleanupScope,
  targetId: string,
  input: PreviewInput,
): Promise<BusinessDeletePreview> {
  const adminId = await requireSuper(actor);
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  const expectedKind = `DELETE_PREVIEW:${scope}`;
  const canonical = canonicalHash({ scope, targetId, reason });

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`request:${requestKey}`}))`;
    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, preview: true, expiresAt: true },
    });
    if (existing && existing.createdByAdminId !== adminId) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
    if (existing && existing.kind !== expectedKind) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);
    if (existing) {
      const bound = existing.input as { id?: string; scope?: string; canonicalHash?: string; previewId?: string } | null;
      if (!bound || bound.id !== targetId || bound.scope !== scope || bound.canonicalHash !== canonical) {
        throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      }
      if (existing.status !== "PREVIEW") throw new V5ApiError("PREVIEW_USED", "删除预览已被使用", 409);
      if (!existing.expiresAt || existing.expiresAt.getTime() < Date.now()) throw new V5ApiError("PREVIEW_EXPIRED", "删除预览已过期", 409);
      const stored = existing.preview as Partial<StoredPublicPreview> | null;
      if (!stored?.fingerprint) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);

      // 旧格式 job 只有 { fingerprint, expiresAt, scope }：按当前数据安全重算公开预览，
      // 结果写回 job.preview；无法安全重算（如指纹已失效）则明确 409，不默认 false。
      const isLegacyShape = !Array.isArray(stored.affected) || typeof stored.restricted !== "boolean";
      if (isLegacyShape) {
        const regeneratedGraph = await collectGraph(tx as unknown as Tx, scope, targetId);
        const regeneratedFingerprint = fingerprintGraph(regeneratedGraph);
        if (!tokensEqual(regeneratedFingerprint, stored.fingerprint)) {
          throw new V5ApiError("PREVIEW_STALE", "旧格式预览与当前数据不一致，请重新预览", 409);
        }
        const regeneratedPreview: StoredPublicPreview = {
          fingerprint: stored.fingerprint,
          expiresAt: existing.expiresAt.toISOString(),
          scope,
          affected: toAffected(regeneratedGraph.rows),
          restricted: regeneratedGraph.blockers.length > 0,
          blocked: regeneratedGraph.blockers.map((b) => ({ model: b.model, reason: b.reason, count: b.count })),
          retained: regeneratedGraph.retained,
          expectedRevision: regeneratedGraph.revision,
          ...(regeneratedGraph.linkedOrderId ? { linkedOrderId: regeneratedGraph.linkedOrderId } : {}),
        };
        await tx.dataMaintenanceJob.update({
          where: { id: existing.id },
          data: { preview: JSON.parse(JSON.stringify(regeneratedPreview)) as Prisma.InputJsonValue },
        });
        const previewId = bound.previewId ?? `${existing.id}.${previewToken(existing.id, regeneratedPreview.fingerprint)}`;
        return {
          previewId,
          fingerprint: regeneratedPreview.fingerprint,
          expiresAt: regeneratedPreview.expiresAt,
          affected: regeneratedPreview.affected,
          restricted: regeneratedPreview.restricted,
          blocked: regeneratedPreview.blocked,
          retained: regeneratedPreview.retained,
          expectedRevision: regeneratedPreview.expectedRevision,
          scope,
          ...(regeneratedPreview.linkedOrderId ? { linkedOrderId: regeneratedPreview.linkedOrderId } : {}),
        };
      }

      const snapshot = stored as StoredPublicPreview;
      const replay: BusinessDeletePreview = {
        previewId: bound.previewId ?? `${existing.id}.${previewToken(existing.id, snapshot.fingerprint)}`,
        fingerprint: snapshot.fingerprint,
        expiresAt: snapshot.expiresAt,
        affected: snapshot.affected,
        restricted: snapshot.restricted,
        blocked: snapshot.blocked,
        retained: snapshot.retained,
        expectedRevision: snapshot.expectedRevision,
        scope,
        ...(snapshot.linkedOrderId ? { linkedOrderId: snapshot.linkedOrderId } : {}),
      };
      return replay;
    }

    const graph = await collectGraph(tx as unknown as Tx, scope, targetId);
    const fingerprint = fingerprintGraph(graph);
    const affected = toAffected(graph.rows);
    const blocked = graph.blockers.map((b) => ({ model: b.model, reason: b.reason, count: b.count }));
    const restricted = graph.blockers.length > 0;
    const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS);

    const publicPreview: StoredPublicPreview = {
      fingerprint,
      expiresAt: expiresAt.toISOString(),
      scope,
      affected,
      restricted,
      blocked,
      retained: graph.retained,
      expectedRevision: graph.revision,
      ...(graph.linkedOrderId ? { linkedOrderId: graph.linkedOrderId } : {}),
    };

    const job = await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "PREVIEW",
        createdByAdminId: adminId,
        requestKey,
        input: JSON.parse(JSON.stringify({ id: targetId, scope, reason, canonicalHash: canonical, previewId: "", graph })) as Prisma.InputJsonValue,
        preview: JSON.parse(JSON.stringify(publicPreview)) as Prisma.InputJsonValue,
        expiresAt,
      },
      select: { id: true },
    });
    const previewId = `${job.id}.${previewToken(job.id, fingerprint)}`;
    await tx.dataMaintenanceJob.update({
      where: { id: job.id },
      data: { input: JSON.parse(JSON.stringify({ id: targetId, scope, reason, canonicalHash: canonical, previewId, graph })) as Prisma.InputJsonValue },
    });
    await recordAdminAction(
      {
        adminId,
        action: `DATA_DELETE_PREVIEW:${scope}`,
        targetType: scopeTargetType(scope),
        targetId,
        detail: { reason, restricted, affected: affected.map((a) => ({ model: a.model, count: a.count })) } as Prisma.InputJsonValue,
      },
      tx,
    );

    return {
      previewId,
      fingerprint,
      expiresAt: expiresAt.toISOString(),
      affected,
      restricted,
      blocked,
      retained: graph.retained,
      expectedRevision: graph.revision,
      scope,
      ...(graph.linkedOrderId ? { linkedOrderId: graph.linkedOrderId } : {}),
    };
  });
}

interface StoredGraph {
  scope?: CleanupScope;
  targetId?: string;
  revision?: number;
  rows?: ScopeRow[];
  detach?: Array<{ model: string; id: string; data: Record<string, unknown> }>;
}

export interface ExecuteResult {
  deleted: true;
  jobId: string;
}

export interface ExecuteInput {
  previewId: string;
  expectedRevision: number;
  reason?: string;
  idempotencyKey?: string;
}

async function applyDetachScalars(
  tx: Tx,
  detach: Array<{ model: string; id: string; data: Record<string, unknown> }>,
): Promise<void> {
  for (const entry of detach) {
    const columns = CONTROLLED_DETACH_PATHS[entry.model] ?? [];
    if (columns.length === 0) continue;
    const data: Record<string, unknown> = {};
    for (const col of columns) data[col] = null;
    await txDelegate(tx, delegateName(entry.model)).update({ where: { id: entry.id }, data });
  }
}

export async function executeBusinessDelete(
  actor: CleanupActor,
  scope: CleanupScope,
  targetId: string,
  input: ExecuteInput,
): Promise<ExecuteResult> {
  const adminId = await requireSuper(actor);
  const reason = requireReason(input.reason);
  requireKey(input.idempotencyKey);
  const expectedKind = `DELETE_PREVIEW:${scope}`;
  const dot = input.previewId.indexOf(".");
  if (dot <= 0 || dot >= input.previewId.length - 1) throw new V5ApiError("PREVIEW_INVALID", "删除预览无效", 400);
  const jobId = input.previewId.slice(0, dot);
  const sig = input.previewId.slice(dot + 1);
  const lockKey = `mutate:${scope}:${targetId}`;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    const job = await tx.dataMaintenanceJob.findUnique({ where: { id: jobId } });
    if (!job || job.createdByAdminId !== adminId || job.kind !== expectedKind) {
      throw new V5ApiError("PREVIEW_INVALID", "删除预览不存在", 404);
    }
    const storedPreview = (job.preview ?? {}) as { fingerprint?: string; scope?: CleanupScope };
    const storedInput = (job.input ?? {}) as { id?: string; scope?: CleanupScope; previewId?: string; graph?: StoredGraph };
    if (storedInput.id !== targetId || storedInput.scope !== scope) throw new V5ApiError("PREVIEW_INVALID", "删除预览不属于当前记录", 409);
    if (!storedPreview.fingerprint) throw new V5ApiError("PREVIEW_INVALID", "删除预览签名不匹配", 400);
    if (!tokensEqual(sig, previewToken(job.id, storedPreview.fingerprint))) {
      throw new V5ApiError("PREVIEW_INVALID", "删除预览签名不匹配", 400);
    }
    if (job.status === "EXECUTED") {
      const stored = (job.result ?? null) as { jobId?: string } | null;
      const priorJobId = stored?.jobId ?? job.id;
      return { deleted: true, jobId: priorJobId };
    }
    if (job.status !== "PREVIEW") throw new V5ApiError("PREVIEW_USED", "删除预览已被使用", 409);
    if (job.expiresAt && job.expiresAt.getTime() < Date.now()) throw new V5ApiError("PREVIEW_EXPIRED", "删除预览已过期", 409);

    const graph = await collectGraph(tx as unknown as Tx, scope, targetId);
    if (graph.blockers.length > 0) {
      throw new V5ApiError("DELETE_RESTRICTED", "存在受限记录，禁止清理", 409, {
        blocked: graph.blockers.map((b) => ({ model: b.model, reason: b.reason, count: b.count })),
      });
    }
    const currentFingerprint = fingerprintGraph(graph);
    if (!tokensEqual(currentFingerprint, storedPreview.fingerprint)) {
      throw new V5ApiError("PREVIEW_STALE", "删除预览与当前数据不一致", 409);
    }
    if (graph.revision !== input.expectedRevision) {
      throw new V5ApiError("REVISION_CONFLICT", "记录版本已变化，请刷新后重试", 409);
    }

    await applyDetachScalars(tx, graph.detach);

    const ordered = orderRows(graph.rows, "delete");
    for (const row of ordered) {
      const del = txDelegate(tx, row.model[0].toLowerCase() + row.model.slice(1));
      await del.delete({ where: { id: row.data.id } });
    }

    await tx.managedRecordState.deleteMany({ where: { resource: scope, recordId: targetId } });

    const backupGraph: StoredGraph = {
      scope,
      targetId,
      revision: graph.revision,
      rows: graph.rows,
      detach: graph.detach,
    };
    await tx.dataMaintenanceJob.update({
      where: { id: job.id },
      data: {
        status: "EXECUTED",
        backup: JSON.parse(JSON.stringify(backupGraph)) as Prisma.InputJsonValue,
        result: { deleted: true, jobId: job.id } as Prisma.InputJsonValue,
        input: JSON.parse(JSON.stringify({ ...storedInput, executionReason: reason, expectedRevision: input.expectedRevision })) as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      {
        adminId,
        action: `DATA_DELETE:${scope}`,
        targetType: scopeTargetType(scope),
        targetId,
        detail: { reason, jobId: job.id, counts: summarizeRows(graph.rows).map((r) => ({ model: r.model, count: r.count })) } as Prisma.InputJsonValue,
      },
      tx,
    );
    return { deleted: true, jobId: job.id };
  });
}

export interface RestoreInput {
  jobId: string;
  reason?: string;
  idempotencyKey?: string;
}

export interface RestoreResult {
  restored: true;
}

/**
 * Reattach all detach backups. Wallet keeps its historical orderId-only logic;
 * Twin.activeStickerId is restored only if the column is still empty so a user's
 * newer sticker choice is never overwritten.
 */
async function reattachWallet(tx: Tx, detach: Array<{ model: string; id: string; data: Record<string, unknown> }>): Promise<void> {
  for (const entry of detach) {
    if (entry.model === "WalletEntry") {
      const current = await tx.walletEntry.findUnique({ where: { id: entry.id } });
      if (!current) throw new V5ApiError("RESTORE_CONFLICT", "财务流水已不存在，无法恢复订单关联", 409, { walletEntryId: entry.id });
      if (current.orderId !== null) {
        throw new V5ApiError("RESTORE_CONFLICT", "财务流水已绑定其它订单", 409, { walletEntryId: entry.id });
      }
      const fingerprint = graphHash([{ model: "WalletEntry", data: current as unknown as Record<string, unknown> }]);
      const originalFingerprint = graphHash([{ model: "WalletEntry", data: { ...entry.data, orderId: null } }]);
      if (fingerprint !== originalFingerprint) {
        throw new V5ApiError("RESTORE_CONFLICT", "财务流水被篡改，拒绝恢复订单关联", 409, { walletEntryId: entry.id });
      }
      const originalOrderId = entry.data.orderId;
      if (typeof originalOrderId !== "string") {
        throw new V5ApiError("RESTORE_CONFLICT", "备份缺少订单关联信息", 409);
      }
      await tx.walletEntry.update({ where: { id: entry.id }, data: { orderId: originalOrderId } });
      continue;
    }
    if (entry.model === "PetPocketTwin") {
      const current = await txDelegate(tx, "petPocketTwin").findUnique({ where: { id: entry.id } });
      if (!current) {
        // The twin may itself have been deleted in this same graph; the restore
        // of the twin row will re-create it with the backup data below.
        continue;
      }
      const originalStickerId = entry.data.activeStickerId;
      // Only re-apply if the current column is still empty — never clobber a
      // user's newer active sticker selection.
      if (current.activeStickerId === null || current.activeStickerId === undefined) {
        if (typeof originalStickerId === "string" && originalStickerId.length > 0) {
          const stickerExists = await txDelegate(tx, "petMomentSticker").findUnique({ where: { id: originalStickerId }, select: { id: true } });
          if (stickerExists) {
            await txDelegate(tx, "petPocketTwin").update({ where: { id: entry.id }, data: { activeStickerId: originalStickerId } });
          }
        }
      }
    }
  }
}

export async function restoreBusinessDelete(
  actor: CleanupActor,
  scope: CleanupScope,
  targetId: string,
  input: RestoreInput,
): Promise<RestoreResult> {
  const adminId = await requireSuper(actor);
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  const expectedKind = `RESTORE_DELETE:${scope}`;
  const canonical = canonicalHash({ scope, targetId, jobId: input.jobId });
  const lockKey = `mutate:${scope}:${targetId}`;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    const existingJob = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
    });
    if (existingJob && existingJob.createdByAdminId !== adminId) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
    if (existingJob && existingJob.kind === expectedKind) {
      const prior = existingJob.input as { canonicalHash?: string } | null;
      if (!prior || prior.canonicalHash !== canonical) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      return { restored: true };
    }
    if (existingJob && existingJob.kind !== expectedKind) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);

    const job = await tx.dataMaintenanceJob.findUnique({ where: { id: input.jobId } });
    if (!job || job.createdByAdminId !== adminId || job.kind !== `DELETE_PREVIEW:${scope}` || job.status !== "EXECUTED" || !job.backup) {
      throw new V5ApiError("RESTORE_UNAVAILABLE", "没有可恢复的删除备份", 404);
    }
    const boundInput = job.input as { id?: string; scope?: CleanupScope } | null;
    if (!boundInput || boundInput.id !== targetId || boundInput.scope !== scope) {
      throw new V5ApiError("RESTORE_CONFLICT", "备份不属于当前记录", 409);
    }
    const backup = job.backup as StoredGraph;
    if (!backup.rows || !Array.isArray(backup.rows) || backup.rows.length === 0) {
      throw new V5ApiError("RESTORE_CONFLICT", "备份数据缺失", 409);
    }

    for (const row of backup.rows) {
      const del = txDelegate(tx, row.model[0].toLowerCase() + row.model.slice(1));
      const existing = await del.findUnique({ where: { id: row.data.id }, select: { id: true } });
      if (existing) throw new V5ApiError("RESTORE_CONFLICT", "记录已存在，不能覆盖", 409, { model: row.model, id: row.data.id });
    }

    // Parent-first restore: reuse the FK graph ordering so a referenced parent
    // is always reinserted before its children. Keep the same graph rows used
    // at delete time (no reordering heuristics).
    const restoreRows = orderRows(backup.rows, "restore");
    await restoreOwnedRows(tx as unknown as Tx, restoreRows);

    await reattachWallet(tx, backup.detach ?? []);

    await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { id: targetId, scope, jobId: input.jobId, reason, canonicalHash: canonical } as Prisma.InputJsonValue,
        preview: {},
        result: { restored: true } as Prisma.InputJsonValue,
      },
    });
    await tx.dataMaintenanceJob.update({ where: { id: input.jobId }, data: { status: "RESTORED" } });
    await recordAdminAction(
      {
        adminId,
        action: `DATA_RESTORE_DELETE:${scope}`,
        targetType: scopeTargetType(scope),
        targetId,
        detail: { reason, jobId: input.jobId, idempotencyKey: requestKey } as Prisma.InputJsonValue,
      },
      tx,
    );
    return { restored: true };
  });
}
