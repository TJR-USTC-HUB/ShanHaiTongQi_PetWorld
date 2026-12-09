import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { MANAGED_RESOURCES, type ManagedResource } from "@/server/admin/data-catalog";
import { AdminRole, Prisma } from "@prisma/client";

/**
 * SUPER-only related-record navigation.
 *
 * Two layers of relation discovery:
 *   1. Explicit business (soft) links that are not modeled as FKs in Prisma
 *      (e.g. ProviderProfile.userId, Media.ownerId, Pet.avatarMediaId...).
 *      Each is only honored when BOTH catalogs are present in the managed
 *      catalog, so the integrator can add `media` / `provider-documents`
 *      catalog entries and the soft links light up automatically.
 *   2. Real FK relations derived from Prisma DMMF, bidirectional, matching
 *      the actual field values of `relationFromFields` -> `relationToFields`
 *      (composite keys included). No assumption that the FK column is `id`.
 *
 * Output is strictly opaque ids + titles (max 80 chars) + counts; never raw
 * rows, never private JSON, never secret fields.
 */

export interface RecordLinkActor {
  id: string;
  role: string;
}

export type RecordLinkDirection = "outgoing" | "incoming";

export interface RecordLinkRecord {
  id: string;
  title: string;
}

export interface RecordLinkGroup {
  direction: RecordLinkDirection;
  relationLabel: string;
  resource: string;
  label: string;
  count: number;
  records: RecordLinkRecord[];
  hasMore: boolean;
}

export interface ManagedRecordLinks {
  resource: string;
  id: string;
  links: RecordLinkGroup[];
}

const TITLE_MAX = 80;
const DEFAULT_PAGE_SIZE = 10;
const ALLOWED_PAGE_SIZES = [10, 20, 50, 100] as const;

export interface ManagedRecordLinksOptions {
  /** Restrict output to groups whose related resource equals this catalog key. */
  linkedResource?: string;
  /** Restrict output to groups of this direction. */
  direction?: RecordLinkDirection;
  /** 1-based page number, positive. */
  page?: number;
  /** Page size, one of 10 | 20 | 50 | 100. Defaults to 10. */
  pageSize?: number;
}
const SECRET_FIELD = /(password|token|secret|hash|cipher|credential|oauth|session|phoneCiphertext|phoneLookupHmac|phoneKeyVersion)/i;

/** Narrow typed boundary over Prisma DMMF dynamic delegates. No `any`. */
interface DynamicDelegate {
  findMany(args: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  findUnique(args: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  count(args: Record<string, unknown>): Promise<number>;
}

function registry(): Record<string, unknown> {
  return prisma as unknown as Record<string, unknown>;
}

function delegateFor(model: string): DynamicDelegate {
  const candidate = registry()[model];
  if (!candidate || typeof candidate !== "object") {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源暂不支持关联查看", 400);
  }
  const del = candidate as Partial<DynamicDelegate>;
  if (!del.findMany || !del.findUnique || !del.count) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源暂不支持关联查看", 400);
  }
  return del as DynamicDelegate;
}

/** DB-verified SUPER admin. The role claim in the token is never trusted. */
async function requireSuperFromDb(actor: RecordLinkActor): Promise<void> {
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
}

/** Case-insensitive catalog lookup by managed model name. */
function resourceByModel(model: string): ManagedResource | null {
  const needle = model.toLowerCase();
  return MANAGED_RESOURCES.find((r) => r.model.toLowerCase() === needle) ?? null;
}

function resourceByKey(key: string): ManagedResource | null {
  const needle = key.toLowerCase();
  return MANAGED_RESOURCES.find((r) => r.key.toLowerCase() === needle) ?? null;
}

function clipTitle(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  return value.length > TITLE_MAX ? `${value.slice(0, TITLE_MAX - 1)}…` : value;
}

const LABEL_OVERRIDES: Record<string, string> = {
  users: "用户",
  providers: "服务者",
  "provider-applications": "服务者申请",
  pets: "宠物",
  addresses: "服务地址",
  conversations: "对话会话",
  orders: "订单",
  contracts: "照护契约",
  visits: "上门记录",
  tasks: "履约任务",
  evidences: "履约证据",
  verifications: "履约核验",
  reports: "履约报告",
  complaints: "投诉",
  "wallet-entries": "模拟余额流水",
  "payment-orders": "支付单",
  postcards: "照料明信片",
  moments: "片刻贴纸",
  voices: "宠物语音",
  "pocket-assets": "口袋资产",
  "pocket-twins": "口袋孪生",
  "knowledge-cards": "知识卡片",
  "admin-audit": "管理操作日志",
  media: "媒体文件",
  "provider-documents": "服务者材料",
};

function resourceLabel(resource: ManagedResource): string {
  return LABEL_OVERRIDES[resource.key] ?? resource.label;
}

/** Resolve the hard-coded relation label between two catalog resources. */
const RELATION_LABELS: Array<{ from: string; to: string; label: string }> = [
  { from: "pets", to: "users", label: "主人" },
  { from: "orders", to: "users", label: "主宠主" },
  { from: "orders", to: "pets", label: "宠物" },
  { from: "orders", to: "providers", label: "服务者" },
  { from: "addresses", to: "users", label: "所属用户" },
  { from: "contracts", to: "orders", label: "订单" },
  { from: "visits", to: "orders", label: "订单" },
  { from: "tasks", to: "orders", label: "订单" },
  { from: "tasks", to: "visits", label: "上门记录" },
  { from: "evidences", to: "orders", label: "订单" },
  { from: "evidences", to: "tasks", label: "任务" },
  { from: "verifications", to: "orders", label: "订单" },
  { from: "verifications", to: "tasks", label: "任务" },
  { from: "reports", to: "orders", label: "订单" },
  { from: "complaints", to: "orders", label: "订单" },
  { from: "wallet-entries", to: "users", label: "用户" },
  { from: "wallet-entries", to: "orders", label: "订单" },
  { from: "postcards", to: "pocket-twins", label: "口袋孪生" },
  { from: "moments", to: "pocket-twins", label: "口袋孪生" },
  { from: "moments", to: "postcards", label: "照料明信片" },
  { from: "voices", to: "pocket-twins", label: "口袋孪生" },
  { from: "voices", to: "postcards", label: "照料明信片" },
  { from: "pocket-assets", to: "pocket-twins", label: "口袋孪生" },
  { from: "pocket-twins", to: "pets", label: "宠物" },
  { from: "payment-orders", to: "users", label: "支付用户" },
  { from: "payment-orders", to: "orders", label: "业务订单" },
];

function relationLabel(fromKey: string, toKey: string, fallback: string): string {
  const match = RELATION_LABELS.find(
    (r) =>
      r.from.toLowerCase() === fromKey.toLowerCase() && r.to.toLowerCase() === toKey.toLowerCase(),
  );
  return match?.label ?? fallback;
}

/** Read a page of rows and their titles via the catalog titleField. */
async function sampleTitles(
  resource: ManagedResource,
  where: Record<string, unknown>,
  page: number,
  pageSize: number,
): Promise<{ count: number; records: RecordLinkRecord[] }> {
  const del = delegateFor(resource.model);
  const titleField = SECRET_FIELD.test(resource.titleField) ? "id" : resource.titleField;
  const select: Record<string, boolean> = { id: true };
  select[titleField] = true;

  const count = await del.count({ where });
  if (count === 0) return { count: 0, records: [] };
  const skip = (page - 1) * pageSize;
  const rows = await del.findMany({
    where,
    skip,
    take: pageSize,
    orderBy: [{ id: "asc" }],
    select,
  });
  const records = rows.map((row) => {
    const id = typeof row.id === "string" ? row.id : String(row.id ?? "");
    const rawTitle = titleField === "id" ? id : row[titleField];
    const title = clipTitle(rawTitle) || id.slice(0, TITLE_MAX);
    return { id, title };
  });
  return { count, records };
}

/** True if the model has an actual FK tuple pointing at the source row. */
interface OutgoingRelation {
  targetModel: string;
  targetKey: string;
  label: string;
  targetId: string;
}

/**
 * Compute outgoing hard FK relations from the source row using DMMF metadata.
 * We resolve `relationFromFields` -> sourceRow values, then look up the target
 * row by `relationToFields` (composite keys included). We never assume the FK
 * column is `id`.
 */
async function outgoingFkLinks(
  sourceModelName: string,
  sourceRow: Record<string, unknown>,
): Promise<OutgoingRelation[]> {
  const models = Prisma.dmmf.datamodel.models;
  const sourceModel = models.find((m) => m.name.toLowerCase() === sourceModelName.toLowerCase());
  if (!sourceModel) return [];
  const out: OutgoingRelation[] = [];

  for (const field of sourceModel.fields) {
    if (field.kind !== "object") continue;
    const fromFields = field.relationFromFields ?? [];
    const toFields = field.relationToFields ?? [];
    if (fromFields.length === 0 || toFields.length === 0) continue;
    if (toFields.length !== fromFields.length) continue;
    const targetResource = resourceByModel(field.type);
    if (!targetResource) continue;

    const where: Record<string, unknown> = {};
    let resolvable = true;
    for (let i = 0; i < toFields.length; i += 1) {
      const fromField = fromFields[i];
      const toField = toFields[i];
      if (!fromField || !toField) { resolvable = false; break; }
      const value = sourceRow[fromField];
      if (value === undefined || value === null) { resolvable = false; break; }
      where[toField] = value;
    }
    if (!resolvable) continue;

    const del = delegateFor(targetResource.model);
    // Composite / non-id unique keys cannot be passed to findUnique without a
    // matching named unique input; use findMany + take:1 with the real tuple.
    const rows = await del.findMany({ where, take: 1, select: { id: true } });
    const target = rows[0];
    if (!target) continue;
    const targetId = typeof target.id === "string" ? target.id : String(target.id ?? "");
    if (!targetId) continue;

    out.push({
      targetModel: targetResource.model,
      targetKey: targetResource.key,
      label: relationLabel(sourceModelName.toLowerCase(), targetResource.key, resourceLabel(targetResource)),
      targetId,
    });
  }
  return out;
}

/**
 * Compute incoming hard FK relations (backrefs) to the source row using DMMF
 * metadata, then aggregate counts + sample ids per catalog resource.
 */
async function incomingFkLinks(
  sourceModelName: string,
  sourceRow: Record<string, unknown>,
): Promise<Array<{ sourceResource: ManagedResource; label: string; where: Record<string, unknown> }>> {
  const models = Prisma.dmmf.datamodel.models;
  const out: Array<{ sourceResource: ManagedResource; label: string; where: Record<string, unknown> }> = [];
  const seen = new Set<string>();

  for (const model of models) {
    const childResource = resourceByModel(model.name);
    if (!childResource) continue;
    for (const field of model.fields) {
      if (field.kind !== "object") continue;
      if (field.type.toLowerCase() !== sourceModelName.toLowerCase()) continue;
      const fromFields = field.relationFromFields ?? [];
      const toFields = field.relationToFields ?? [];
      if (fromFields.length === 0 || toFields.length === 0) continue;
      if (toFields.length !== fromFields.length) continue;

      const where: Record<string, unknown> = {};
      let resolvable = true;
      for (let i = 0; i < fromFields.length; i += 1) {
        const fromField = fromFields[i];
        const toField = toFields[i];
        if (!fromField || !toField) { resolvable = false; break; }
        const parentValue = sourceRow[toField];
        if (parentValue === undefined || parentValue === null) { resolvable = false; break; }
        where[fromField] = parentValue;
      }
      if (!resolvable) continue;

      // Deduplicate by (child resource, field) so each (resource, relation) is
      // reported once even if multiple FK fields point at the same parent row.
      const dedupeKey = `${childResource.key}:${field.name}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      out.push({
        sourceResource: childResource,
        label: relationLabel(childResource.key, sourceModelName.toLowerCase(), resourceLabel(childResource)),
        where,
      });
    }
  }
  return out;
}

interface SoftLinkSpec {
  /** Source catalog key whose row carries the id reference. */
  source: string;
  /** Field name on the source row that holds the referenced id(s). */
  field: string;
  /** Target catalog key. */
  target: string;
  /** Direction from the source record's perspective. */
  direction: RecordLinkDirection;
  /** Chinese relation label, valid for both directions. */
  label: string;
  /** True when the source field is a String[] (assetIds, etc.). */
  list?: boolean;
}

/**
 * Explicit soft business links that would otherwise be lost because they are
 * not modeled as real FKs. Only `source` AND `target` must exist in the
 * managed catalog for a link to be honored; this lets the integrator add
 * `media` / `provider-documents` catalog entries without changing this module.
 */
const SOFT_LINKS: SoftLinkSpec[] = [
  { source: "providers", field: "userId", target: "users", direction: "outgoing", label: "关联用户" },
  { source: "media", field: "ownerId", target: "users", direction: "outgoing", label: "上传用户" },
  { source: "pets", field: "avatarMediaId", target: "media", direction: "outgoing", label: "头像媒体" },
  { source: "provider-documents", field: "applicantId", target: "users", direction: "outgoing", label: "申请人" },
  { source: "provider-documents", field: "providerId", target: "providers", direction: "outgoing", label: "关联服务者" },
  { source: "complaints", field: "complainantUserId", target: "users", direction: "outgoing", label: "投诉人" },
  { source: "complaints", field: "respondentUserId", target: "users", direction: "outgoing", label: "被投诉人" },
  { source: "postcards", field: "assetIds", target: "pocket-assets", direction: "outgoing", label: "关联口袋资产", list: true },
  { source: "moments", field: "sourceAssetIds", target: "pocket-assets", direction: "outgoing", label: "来源口袋资产", list: true },
  { source: "moments", field: "posterAssetId", target: "pocket-assets", direction: "outgoing", label: "海报口袋资产" },
  { source: "voices", field: "assetId", target: "pocket-assets", direction: "outgoing", label: "语音口袋资产" },
  { source: "voices", field: "sourceAssetId", target: "pocket-assets", direction: "outgoing", label: "来源口袋资产" },
];

/**
 * Read the value of a soft-link field from the source row.
 * Returns an array of ids (single value -> one element; array -> filtered ids).
 */
function softLinkIds(spec: SoftLinkSpec, row: Record<string, unknown>): string[] {
  const raw = row[spec.field];
  if (spec.list) {
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === "string" && v.length > 0);
  }
  if (typeof raw === "string" && raw.length > 0) return [raw];
  return [];
}

/** Ensure the source row has the soft-link field before calling the DB. */
function sourceHasField(model: string, field: string): boolean {
  const dmmf = Prisma.dmmf.datamodel.models.find((m) => m.name.toLowerCase() === model.toLowerCase());
  if (!dmmf) return false;
  return dmmf.fields.some((f) => f.name === field);
}

function groupKey(group: RecordLinkGroup): string {
  return `${group.direction}:${group.resource}:${group.relationLabel}:${group.label}`;
}

/**
 * Bounded record-links builder. This module is a strict read-only path:
 * never writes to the DB, never touches audit/state tables, never returns
 * raw rows or private JSON. Archived or history records remain navigable.
 */
function normalizePage(page: number | undefined): number {
  if (page === undefined) return 1;
  if (!Number.isFinite(page) || !Number.isInteger(page) || page < 1) {
    throw new V5ApiError("INVALID_QUERY", "页码必须为正整数", 400);
  }
  return page;
}

function normalizePageSize(pageSize: number | undefined): number {
  if (pageSize === undefined) return DEFAULT_PAGE_SIZE;
  if (!ALLOWED_PAGE_SIZES.includes(pageSize as (typeof ALLOWED_PAGE_SIZES)[number])) {
    throw new V5ApiError("INVALID_QUERY", "每页数量仅支持 10/20/50/100", 400);
  }
  return pageSize;
}

export async function getManagedRecordLinks(
  actor: RecordLinkActor,
  resourceKey: string,
  id: string,
  options?: ManagedRecordLinksOptions,
): Promise<ManagedRecordLinks> {
  await requireSuperFromDb(actor);

  const page = normalizePage(options?.page);
  const pageSize = normalizePageSize(options?.pageSize);
  const filterDirection = options?.direction;
  const filterResourceRaw =
    typeof options?.linkedResource === "string" ? options.linkedResource.trim() : "";
  let filterResourceKey: string | null = null;
  if (filterResourceRaw.length > 0) {
    const matched = resourceByKey(filterResourceRaw);
    if (!matched) throw new V5ApiError("NOT_FOUND", "关联资源不存在", 404);
    filterResourceKey = matched.key;
  }
  const matchesFilter = (group: RecordLinkGroup): boolean => {
    if (filterDirection && group.direction !== filterDirection) return false;
    if (filterResourceKey && group.resource.toLowerCase() !== filterResourceKey.toLowerCase()) {
      return false;
    }
    return true;
  };

  const key = typeof resourceKey === "string" ? resourceKey.trim() : "";
  if (key.length === 0) throw new V5ApiError("NOT_FOUND", "管理资源不存在", 404);
  const resource = resourceByKey(key);
  if (!resource) throw new V5ApiError("NOT_FOUND", "管理资源不存在", 404);

  const recordId = typeof id === "string" ? id.trim() : "";
  if (recordId.length === 0) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);

  const sourceDel = delegateFor(resource.model);
  const sourceRow = await sourceDel.findUnique({ where: { id: recordId } });
  if (!sourceRow) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);

  const links: RecordLinkGroup[] = [];
  const mergeInto = new Map<string, RecordLinkGroup>();
  const addGroup = (group: RecordLinkGroup) => {
    const k = groupKey(group);
    const existing = mergeInto.get(k);
    if (existing) {
      // Merge multiple logical sources into one group: sum counts and keep
      // unique ids within the page bound.
      existing.count += group.count;
      const seenIds = new Set(existing.records.map((r) => r.id));
      for (const rec of group.records) {
        if (existing.records.length >= pageSize) break;
        if (seenIds.has(rec.id)) continue;
        existing.records.push(rec);
        seenIds.add(rec.id);
      }
      const skipTotal = (page - 1) * pageSize;
      existing.hasMore = existing.count > skipTotal + existing.records.length;
      return;
    }
    mergeInto.set(k, group);
    links.push(group);
  };

  // 1) Outgoing hard FK relations (source row -> referenced parent rows).
  const outgoingHits = await outgoingFkLinks(resource.model, sourceRow);
  const outgoingByTarget = new Map<string, { ids: Set<string>; label: string }>();
  for (const hit of outgoingHits) {
    const bucket = outgoingByTarget.get(hit.targetKey);
    if (bucket) {
      bucket.ids.add(hit.targetId);
    } else {
      outgoingByTarget.set(hit.targetKey, { ids: new Set([hit.targetId]), label: hit.label });
    }
  }
  for (const [targetKey, bucket] of outgoingByTarget) {
    const targetResource = resourceByKey(targetKey);
    if (!targetResource) continue;
    const candidate: RecordLinkGroup = {
      direction: "outgoing",
      relationLabel: bucket.label,
      resource: targetResource.key,
      label: resourceLabel(targetResource),
      count: 0,
      records: [],
      hasMore: false,
    };
    if (!matchesFilter(candidate)) continue;
    const sample = await sampleTitles(
      targetResource,
      { id: { in: [...bucket.ids] } },
      page,
      pageSize,
    );
    if (sample.count === 0) continue;
    addGroup({
      ...candidate,
      count: sample.count,
      records: sample.records,
      hasMore: sample.count > (page - 1) * pageSize + sample.records.length,
    });
  }

  // 2) Incoming hard FK relations (other rows -> source row).
  const incomingGroups = await incomingFkLinks(resource.model, sourceRow);
  const incomingByResource = new Map<string, { label: string; where: Record<string, unknown>; resource: ManagedResource }>();
  for (const incoming of incomingGroups) {
    // Merge multiple FK fields targeting the same child resource with OR.
    const k = incoming.sourceResource.key;
    const existing = incomingByResource.get(k);
    if (existing) {
      const or = (existing.where.OR as Array<Record<string, unknown>> | undefined) ?? [];
      or.push(incoming.where);
      existing.where = { OR: or };
      // If the existing where has plain keys + OR, keep both for safety.
      const plainKeys = Object.keys(existing.where).filter((p) => p !== "OR");
      if (plainKeys.length > 0) {
        const keep = { ...existing.where };
        delete keep.OR;
        existing.where = { AND: [keep, { OR: or }] };
      }
      continue;
    }
    incomingByResource.set(k, {
      label: incoming.label,
      where: incoming.where,
      resource: incoming.sourceResource,
    });
  }
  for (const incoming of incomingByResource.values()) {
    const candidate: RecordLinkGroup = {
      direction: "incoming",
      relationLabel: incoming.label,
      resource: incoming.resource.key,
      label: resourceLabel(incoming.resource),
      count: 0,
      records: [],
      hasMore: false,
    };
    if (!matchesFilter(candidate)) continue;
    const sample = await sampleTitles(incoming.resource, incoming.where, page, pageSize);
    if (sample.count === 0) continue;
    addGroup({
      ...candidate,
      count: sample.count,
      records: sample.records,
      hasMore: sample.count > (page - 1) * pageSize + sample.records.length,
    });
  }

  // 3) Soft business links where BOTH sides are catalogued AND the source
  //    row has the referenced field. These complement hard FKs without
  //    duplicating incoming/outgoing groups.
  for (const spec of SOFT_LINKS) {
    if (spec.source.toLowerCase() !== resource.key.toLowerCase()) continue;
    const targetResource = resourceByKey(spec.target);
    if (!targetResource) continue;
    if (!sourceHasField(resource.model, spec.field)) continue;
    const ids = softLinkIds(spec, sourceRow);
    if (ids.length === 0) continue;
    const candidate: RecordLinkGroup = {
      direction: spec.direction,
      relationLabel: spec.label,
      resource: targetResource.key,
      label: resourceLabel(targetResource),
      count: 0,
      records: [],
      hasMore: false,
    };
    if (!matchesFilter(candidate)) continue;
    const sample = await sampleTitles(targetResource, { id: { in: ids } }, page, pageSize);
    if (sample.count === 0) continue;
    addGroup({
      ...candidate,
      count: sample.count,
      records: sample.records,
      hasMore: sample.count > (page - 1) * pageSize + sample.records.length,
    });
  }

  return { resource: resource.key, id: recordId, links };
}
