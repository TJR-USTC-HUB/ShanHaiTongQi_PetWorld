import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import {
  getManagedResource,
  resourceMetadata,
  type ManagedField,
  type ManagedResource,
} from "@/server/admin/data-catalog";
import { recordAdminAction } from "@/server/admin/audit";
import { invalidateKnowledge } from "@/server/ai/knowledge";
import {
  isBusinessCleanupScope,
  previewBusinessDelete,
  executeBusinessDelete,
  restoreBusinessDelete,
  type BusinessDeletePreview,
  type CleanupScope,
} from "@/server/admin/business-cleanup";
import { Prisma } from "@prisma/client";
import { createHmac } from "node:crypto";
import {
  createManagedContent,
  updateManagedContent,
} from "@/server/admin/managed-content";

/** SUPER-only entry guards. Narrow domain consoles keep their own guards. */
export interface SuperActor {
  id: string;
  role: "SUPER";
}

const PAGE_SIZES = [10, 20, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export interface ListQuery {
  search?: string;
  sortKey?: string;
  sortDir?: "asc" | "desc";
  page: number;
  pageSize: PageSize;
  filters?: Record<string, string>;
}

/** A narrow typed boundary over Prisma DMMF dynamic delegates. No `any`. */
interface DynamicDelegate {
  findMany(args: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  findUnique(args: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  count(args: Record<string, unknown>): Promise<number>;
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  update(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  delete(args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

function delegateFor(model: string): DynamicDelegate {
  const registry = prisma as unknown as Record<string, unknown>;
  const candidate = registry[model];
  if (!candidate || typeof candidate !== "object") {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源暂不支持通用管理", 400);
  }
  const del = candidate as Partial<DynamicDelegate>;
  if (!del.findMany || !del.findUnique || !del.count) {
    throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源暂不支持通用管理", 400);
  }
  return del as DynamicDelegate;
}

const SECRET_FIELD = /(password|token|secret|hash|cipher|credential|oauth|phoneCiphertext|session)/i;

/** Resolve Prisma field metadata via DMMF to validate types without trusting input. */
interface FieldMeta {
  name: string;
  kind: string;
  type: string;
  isList: boolean;
  isRequired: boolean;
  enumName?: string;
  relationResource?: string;
}

function fieldMeta(resource: ManagedResource, key: string): FieldMeta | null {
  const dmmf = Prisma.dmmf.datamodel.models.find((m) => m.name.toLowerCase() === resource.model.toLowerCase());
  if (!dmmf) return null;
  const field = dmmf.fields.find((f) => f.name === key);
  if (!field) return null;
  return {
    name: field.name,
    kind: field.kind,
    type: field.type,
    isList: field.isList,
    isRequired: field.isRequired,
  };
}

function enumValues(enumName: string): string[] {
  const dmmfEnum = Prisma.dmmf.datamodel.enums.find((e) => e.name === enumName);
  return dmmfEnum ? dmmfEnum.values.map((v) => v.name) : [];
}

function readOnlyField(resource: ManagedResource, key: string): boolean {
  const field = resource.fields.find((f) => f.key === key);
  return !!field && field.readOnly === true;
}

function writableField(resource: ManagedResource, key: string): ManagedField | null {
  const field = resource.fields.find((f) => f.key === key);
  if (!field || field.readOnly) return null;
  return field;
}

/** Field is writable for create if not readOnly (createOnly is allowed on create). */
function creatableField(resource: ManagedResource, key: string): ManagedField | null {
  const field = resource.fields.find((f) => f.key === key);
  if (!field || field.readOnly) return null;
  return field;
}

/** Field is writable for update only if not readOnly and not createOnly. */
function updatableField(resource: ManagedResource, key: string): ManagedField | null {
  const field = resource.fields.find((f) => f.key === key);
  if (!field || field.readOnly || field.createOnly) return null;
  return field;
}

function modelScalars(model: string): Set<string> | null {
  const dmmf = Prisma.dmmf.datamodel.models.find((m) => m.name.toLowerCase() === model.toLowerCase());
  if (!dmmf) return null;
  const out = new Set<string>();
  for (const f of dmmf.fields) if (f.kind === "scalar" || f.kind === "enum") out.add(f.name);
  return out;
}

/** Projection constrained to real DMMF scalar columns of the model. */
function projection(resource: ManagedResource, extra: string[] = []): Record<string, boolean> {
  const scalars = modelScalars(resource.model);
  const select: Record<string, boolean> = {};
  const candidates = new Set<string>(["id"]);
  for (const col of resource.columns) candidates.add(col.key);
  for (const f of resource.fields) candidates.add(f.key);
  for (const key of extra) candidates.add(key);
  for (const key of candidates) {
    if (SECRET_FIELD.test(key)) continue;
    if (scalars && !scalars.has(key)) continue;
    select[key] = true;
  }
  if (!select.id) select.id = true;
  return select;
}

/** Detail projection: catalog fields incl. readOnly, but never secrets or non-scalars. */
function detailProjection(resource: ManagedResource): Record<string, boolean> {
  const scalars = modelScalars(resource.model);
  const select: Record<string, boolean> = { id: true };
  const candidates = new Set<string>([resource.titleField]);
  for (const f of resource.fields) candidates.add(f.key);
  for (const col of resource.columns) candidates.add(col.key);
  candidates.add("createdAt");
  candidates.add("updatedAt");
  for (const key of candidates) {
    if (!key || SECRET_FIELD.test(key)) continue;
    if (scalars && !scalars.has(key)) continue;
    select[key] = true;
  }
  return select;
}

const stateSelect = { id: true, revision: true, archivedAt: true, disabledAt: true, reason: true, updatedAt: true } as const;

/** Runtime guard: DB-verified SUPER admin, not literal-type trust. */
function assertSuper(actor: SuperActor): string {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  if (actor.role !== "SUPER") throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  return actor.id;
}

async function requireAdminSuper(actor: SuperActor): Promise<string> {
  const adminId = assertSuper(actor);
  const admin = await prisma.adminAccount.findUnique({ where: { id: adminId }, select: { role: true, status: true } });
  if (!admin || admin.role !== "SUPER" || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return adminId;
}

const ADMIN_ROLE_VALUES = new Set(["USER"]);

/** Advisory transaction locks for serialized create/update/state per resource:id. */
async function acquireResourceLock(tx: Prisma.TransactionClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

interface RecordStateShape {
  revision: number;
  archivedAt: Date | null;
  disabledAt: Date | null;
  reason: string;
}

export interface ManagedListRow {
  id: string;
  values: Record<string, unknown>;
  state: { archivedAt: string | null; disabledAt: string | null; revision: number };
}

export interface ManagedListResult {
  resource: string;
  items: ManagedListRow[];
  total: number;
  page: number;
  pageSize: PageSize;
  sortKey: string;
  sortDir: "asc" | "desc";
}

function clampPageSize(input: number): PageSize {
  return (PAGE_SIZES as readonly number[]).includes(input) ? (input as PageSize) : 20;
}

function resolveIdField(resource: ManagedResource): string {
  return resource.fields.some((f) => f.key === "id") || resource.key === "users" ? "id" : "id";
}

function searchWhere(resource: ManagedResource, search?: string): Record<string, unknown> {
  if (!search) return {};
  const fields = resource.searchFields.filter((f) => !SECRET_FIELD.test(f));
  if (fields.length === 0) return {};
  return { OR: fields.map((field) => ({ [field]: { contains: search, mode: "insensitive" } })) };
}

function filterWhere(resource: ManagedResource, filters?: Record<string, string>): Record<string, unknown> {
  if (!filters) return {};
  const where: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(filters)) {
    if (raw === undefined || raw === "" || SECRET_FIELD.test(key)) continue;
    if (!resource.columns.some((c) => c.key === key) && !resource.fields.some((f) => f.key === key)) continue;
    const meta = fieldMeta(resource, key);
    if (!meta || (meta.kind !== "scalar" && meta.kind !== "enum")) continue;
    if (meta.kind === "enum") {
      const allowed = enumValues(meta.type);
      if (allowed.length > 0 && !allowed.includes(raw)) continue;
      where[key] = raw;
      continue;
    }
    switch (meta.type) {
      case "Boolean":
        if (raw !== "true" && raw !== "false") continue;
        where[key] = raw === "true";
        break;
      case "Int":
      case "BigInt":
      case "Float":
      case "Decimal": {
        const num = Number(raw);
        if (!Number.isFinite(num)) continue;
        where[key] = meta.type === "BigInt" ? BigInt(Math.trunc(num)) : num;
        break;
      }
      case "DateTime": {
        const dt = new Date(raw);
        if (Number.isNaN(dt.getTime())) continue;
        where[key] = dt;
        break;
      }
      case "String":
        where[key] = raw;
        break;
      default:
        // unsupported scalar filter type is skipped instead of passing raw string
        continue;
    }
  }
  return where;
}

function safeTitle(resource: ManagedResource, row: Record<string, unknown>): string {
  const title = row[resource.titleField];
  return typeof title === "string" ? title : String(row.id ?? "");
}

export async function listRecords(resourceKey: string, query: ListQuery): Promise<ManagedListResult> {
  const resource = getManagedResource(resourceKey);
  const del = delegateFor(resource.model);
  const page = Math.max(1, Math.floor(query.page || 1));
  const pageSize = clampPageSize(query.pageSize);
  const allowedSort = new Set([...resource.columns.map((c) => c.key), "id", "createdAt", "updatedAt"]);
  const scalars = modelScalars(resource.model) ?? new Set<string>();
  const requestedSort = query.sortKey && allowedSort.has(query.sortKey) && !SECRET_FIELD.test(query.sortKey) && scalars.has(query.sortKey) ? query.sortKey : null;
  const sortKey = requestedSort ?? (scalars.has("createdAt") ? "createdAt" : "id");
  const sortDir = query.sortDir === "asc" ? "asc" : "desc";

  const where: Record<string, unknown> = { ...searchWhere(resource, query.search), ...filterWhere(resource, query.filters) };
  const orderBy: Array<Record<string, "asc" | "desc">> = [{ [sortKey]: sortDir }];
  if (sortKey !== "id") orderBy.push({ id: "asc" });
  const [rows, total] = await Promise.all([
    del.findMany({
      where,
      orderBy,
      take: pageSize,
      skip: (page - 1) * pageSize,
      select: projection(resource),
    }),
    del.count({ where }),
  ]);

  const revisionMap = await loadStateMap(resource.key, rows.map((r) => String(r.id)));
  const items: ManagedListRow[] = rows.map((row) => {
    const id = String(row.id);
    const state = revisionMap.get(id);
    const values: Record<string, unknown> = { id };
    for (const col of resource.columns) {
      const value = row[col.key];
      if (value !== undefined && !SECRET_FIELD.test(col.key)) {
        values[col.key] = value instanceof Date ? value.toISOString() : value;
      }
    }
    return {
      id,
      values,
      state: {
        revision: state ? state.revision : 0,
        archivedAt: state?.archivedAt ? state.archivedAt.toISOString() : null,
        disabledAt: state?.disabledAt ? state.disabledAt.toISOString() : null,
      },
    };
  });

  return { resource: resource.key, items, total, page, pageSize, sortKey, sortDir };
}

async function loadStateMap(resourceKey: string, ids: string[]): Promise<Map<string, RecordStateShape>> {
  if (ids.length === 0) return new Map();
  const states = await prisma.managedRecordState.findMany({
    where: { resource: resourceKey, recordId: { in: ids } },
    select: { recordId: true, revision: true, archivedAt: true, disabledAt: true, reason: true },
  });
  const map = new Map<string, RecordStateShape>();
  for (const s of states) {
    map.set(s.recordId, { revision: s.revision, archivedAt: s.archivedAt, disabledAt: s.disabledAt, reason: s.reason });
  }
  return map;
}

export interface ManagedDetail {
  resource: string;
  metadata: ManagedResource;
  id: string;
  values: Record<string, unknown>;
  state: { archivedAt: string | null; disabledAt: string | null; revision: number };
  actions: { canUpdate: boolean; canArchive: boolean; canRestore: boolean; canDisable: boolean; canEnable: boolean; canDelete: boolean };
  domain?: string;
}

export async function getDetail(resourceKey: string, id: string): Promise<ManagedDetail> {
  const resource = getManagedResource(resourceKey);
  const del = delegateFor(resource.model);
  const row = await del.findUnique({ where: { id }, select: detailProjection(resource) });
  if (!row) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
  const state = await prisma.managedRecordState.findUnique({
    where: { resource_recordId: { resource: resource.key, recordId: id } },
    select: stateSelect,
  });
  const values: Record<string, unknown> = { id };
  for (const f of resource.fields) {
    if (SECRET_FIELD.test(f.key)) continue;
    const value = row[f.key];
    if (value !== undefined) values[f.key] = value instanceof Date ? value.toISOString() : value;
  }
  const archived = !!state?.archivedAt;
  const disabled = !!state?.disabledAt;
  const orderRow = resource.key === "orders" ? (row as unknown as { status?: unknown; ownerConfirmedAt?: unknown; providerConfirmedAt?: unknown }) : null;
  const orderLocked = !!orderRow && (
    (orderRow.status !== "DRAFT" && orderRow.status !== "NEEDS_INFO") ||
    !!orderRow.ownerConfirmedAt ||
    !!orderRow.providerConfirmedAt
  );
  const metadata = resourceMetadata(resource);
  const effectiveMetadata = orderLocked
    ? {
        ...metadata,
        fields: metadata.fields.map((f: ManagedField) =>
          SECRET_FIELD.test(f.key) || (f.readOnly as boolean | undefined) || f.createOnly
            ? f
            : { ...f, readOnly: true },
        ),
      }
    : metadata;
  return {
    resource: resource.key,
    metadata: effectiveMetadata,
    id,
    values,
    state: { revision: state?.revision ?? 0, archivedAt: state?.archivedAt?.toISOString() ?? null, disabledAt: state?.disabledAt?.toISOString() ?? null },
    actions: {
      canUpdate: resource.fields.some((f) => !f.readOnly && !f.createOnly) && !archived && !disabled && !orderLocked,
      canArchive: resource.canArchive && !archived,
      canRestore: resource.canArchive && archived,
      canDisable: resource.canDisable && !disabled,
      canEnable: resource.canDisable && disabled,
      canDelete: resource.canDelete,
    },
    ...(resource.domain ? { domain: resource.domain } : {}),
  };
}

interface ValidationContext {
  resource: ManagedResource;
}

/** Coerce and validate a single catalog field value using DMMF metadata. */
async function coerceFieldValue(ctx: ValidationContext, field: ManagedField, raw: unknown): Promise<unknown> {
  const meta = fieldMeta(ctx.resource, field.key);
  if (field.type === "relation") {
    if (raw === null) return null;
    if (typeof raw !== "string" || raw.length === 0) {
      throw new V5ApiError("VALIDATION_ERROR", `${field.label} 关联值不正确`, 400);
    }
    const target = field.resource ? getManagedResource(field.resource) : null;
    if (!target) throw new V5ApiError("VALIDATION_ERROR", `${field.label} 关联资源未配置`, 400);
    const del = delegateFor(target.model);
    const exists = await del.findUnique({ where: { id: raw }, select: { id: true } });
    if (!exists) throw new V5ApiError("FK_NOT_FOUND", `${field.label} 关联记录不存在`, 400);
    return raw;
  }
  if (raw === null) {
    if (meta?.isRequired) throw new V5ApiError("VALIDATION_ERROR", `${field.label} 为必填字段`, 400);
    return null;
  }
  if (field.type === "boolean") {
    if (typeof raw !== "boolean") throw new V5ApiError("VALIDATION_ERROR", `${field.label} 必须为布尔值`, 400);
    return raw;
  }
  if (field.type === "number") {
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw new V5ApiError("VALIDATION_ERROR", `${field.label} 必须为数字`, 400);
    return raw;
  }
  if (field.type === "datetime") {
    if (typeof raw !== "string") throw new V5ApiError("VALIDATION_ERROR", `${field.label} 必须为时间字符串`, 400);
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) throw new V5ApiError("VALIDATION_ERROR", `${field.label} 时间格式不正确`, 400);
    return date;
  }
  if (field.type === "json") {
    if (typeof raw !== "object" || raw === null) throw new V5ApiError("VALIDATION_ERROR", `${field.label} 必须为 JSON 值`, 400);
    return raw as Prisma.InputJsonValue;
  }
  if (field.type === "select") {
    if (typeof raw !== "string") throw new V5ApiError("VALIDATION_ERROR", `${field.label} 选择值不正确`, 400);
    if (meta?.kind === "enum") {
      const allowed = enumValues(meta.type);
      if (allowed.length > 0 && !allowed.includes(raw)) {
        throw new V5ApiError("VALIDATION_ERROR", `${field.label} 枚举值不合法`, 400, { allowed });
      }
    } else if (field.options && field.options.length > 0 && !field.options.some((o) => o.value === raw)) {
      throw new V5ApiError("VALIDATION_ERROR", `${field.label} 枚举值不合法`, 400);
    }
    return raw;
  }
  // text / textarea
  if (typeof raw !== "string") throw new V5ApiError("VALIDATION_ERROR", `${field.label} 必须为字符串`, 400);
  if (meta?.isList) {
    // catalog uses json for arrays; but guard so text-to-list never silently coerces
    throw new V5ApiError("VALIDATION_ERROR", `${field.label} 需以数组形式提交`, 400);
  }
  return raw;
}

async function validatePayload(resource: ManagedResource, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input)) {
    const field = writableField(resource, key);
    if (!field) throw new V5ApiError("FIELD_FORBIDDEN", `字段 ${key} 不允许修改`, 400);
    data[key] = await coerceFieldValue({ resource }, field, raw);
  }
  return data;
}

async function validateCreatePayload(resource: ManagedResource, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input)) {
    const field = creatableField(resource, key);
    if (!field) throw new V5ApiError("FIELD_FORBIDDEN", `字段 ${key} 不允许新建`, 400);
    data[key] = await coerceFieldValue({ resource }, field, raw);
  }
  return data;
}

async function validateUpdatePayload(resource: ManagedResource, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input)) {
    const field = updatableField(resource, key);
    if (!field) {
      const existing = resource.fields.find((f) => f.key === key);
      if (existing && existing.createOnly) {
        throw new V5ApiError("FIELD_CREATE_ONLY", `字段 ${key} 仅可在创建时初始化，不允许更新`, 400);
      }
      throw new V5ApiError("FIELD_FORBIDDEN", `字段 ${key} 不允许修改`, 400);
    }
    data[key] = await coerceFieldValue({ resource }, field, raw);
  }
  return data;
}

function requireReason(reason: string | undefined): string {
  if (!reason || reason.trim().length < 3) throw new V5ApiError("REASON_REQUIRED", "必须填写变更原因", 400);
  return reason.trim();
}

function requireKey(idempotencyKey: string | undefined): string {
  if (!idempotencyKey || idempotencyKey.length < 4) throw new V5ApiError("IDEMPOTENCY_REQUIRED", "必须提供幂等键", 400);
  return idempotencyKey;
}

const TERMINAL_STATUSES = new Set(["COMPLETED","ARCHIVED","CANCELLED"]);

function canonicalFingerprint(value: unknown): string {
  return createHmac("sha256", "canonical")
    .update(stableStringify(value))
    .digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => stableStringify(v)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

function jobKindMatches(kind: string, expected: string): boolean {
  return kind === expected;
}

async function findRequestJob(
  requestKey: string,
): Promise<{ id: string; kind: string; status: string; createdByAdminId: string; input: unknown; result: unknown } | null> {
  const job = await prisma.dataMaintenanceJob.findUnique({
    where: { requestKey },
    select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
  });
  return job;
}

interface PriorMutationResult { revision?: number; id?: string; archivedAt?: string | null; disabledAt?: string | null; }

function priorMatches(
  job: { kind: string; input: unknown; createdByAdminId: string } | null,
  expectedKind: string,
  adminId: string,
  canonical: string,
): PriorMutationResult | null {
  if (!job) return null;
  if (job.kind !== expectedKind) return null;
  if (job.createdByAdminId !== adminId) return null;
  const stored = job.input as { canonicalHash?: string; result?: PriorMutationResult } | null;
  if (!stored || stored.canonicalHash !== canonical) return null;
  return stored.result ?? null;
}

export interface MutationInput {
  data: Record<string, unknown>;
  reason?: string;
  idempotencyKey?: string;
}

function rejectForbiddenRoleMutation(resource: ManagedResource, data: Record<string, unknown>): void {
  if (resource.key === "users" && "role" in data) {
    const role = data.role;
    if (typeof role !== "string" || !ADMIN_ROLE_VALUES.has(role)) {
      throw new V5ApiError("FIELD_FORBIDDEN", "不能通过通用引擎修改角色", 400);
    }
  }
  for (const key of Object.keys(data)) {
    if (/(wallet|balance|price|amount|refund|fee|cents)/i.test(key)) {
      throw new V5ApiError("FIELD_FORBIDDEN", `字段 ${key} 由领域流程维护，禁止修改`, 400);
    }
  }
}

// Content resources routed to managed-content; each key maps to the exact
// server-side whitelist in managed-content. Users/providers/pets/addresses/
// orders/conversations are deliberately NOT re-routed here except where the
// content module owns the create/update flow.
const CONTENT_CREATE_ROUTE = new Set<string>([
  "conversations",
  "provider-applications",
  "postcards",
  "moments",
  "pocket-twins",
]);

const CONTENT_UPDATE_ROUTE = new Set<string>([
  "postcards",
  "moments",
  "voices",
  "pocket-assets",
  "pocket-twins",
  "media",
  "provider-applications",
]);

/**
 * Server-side domain defaults for generic create. These fill Prisma-required
 * columns the UI catalog intentionally treats as optional (e.g. pets.profile /
 * pets.publicPrefs marked optional so the Create form omits empty values). Only
 * applied when the caller did not provide the field, so real JSON is preserved.
 * Applied before canonical fingerprint so same-key replays stay identical.
 */
const SERVER_CREATE_DEFAULTS: Record<string, Record<string, unknown>> = {
  pets: {
    profile: {},
    publicPrefs: {},
  },
};

function applyServerCreateDefaults(resource: ManagedResource, data: Record<string, unknown>): void {
  const defaults = SERVER_CREATE_DEFAULTS[resource.key];
  if (!defaults) return;
  for (const [key, value] of Object.entries(defaults)) {
    if (key in data) continue;
    if (!creatableField(resource, key)) continue;
    data[key] = value;
  }
}

export async function createRecord(actor: SuperActor, resourceKey: string, input: MutationInput): Promise<{ id: string; state: { revision: number } }> {
  const adminId = await requireAdminSuper(actor);
  const resource = getManagedResource(resourceKey);
  if (!resource.canCreate) throw new V5ApiError("CREATE_FORBIDDEN", "该资源不支持新建", 400);
  if (CONTENT_CREATE_ROUTE.has(resource.key)) {
    const reason = requireReason(input.reason);
    const idempotencyKey = requireKey(input.idempotencyKey);
    const created = await createManagedContent(actor, resource.key, { data: input.data, reason, idempotencyKey });
    return { id: created.id, state: { revision: 0 } };
  }
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  const data = await validateCreatePayload(resource, input.data);
  rejectForbiddenRoleMutation(resource, data);
  applyServerCreateDefaults(resource, data);
  for (const f of resource.fields) {
    if (f.required && !f.readOnly && !(f.key in data)) {
      throw new V5ApiError("VALIDATION_ERROR", `${f.label} 为必填字段`, 400);
    }
  }
  const canonical = canonicalFingerprint({ resource: resource.key, data });
  const expectedKind = `CREATE:${resource.key}`;
  const del = delegateFor(resource.model);
  const lockKey = `create:${resource.key}:${requestKey}`;

  const result = await prisma.$transaction(async (tx) => {
    await acquireResourceLock(tx, lockKey);
    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
    });
    const prior = priorMatches(existing, expectedKind, adminId, canonical);
    if (existing && existing.createdByAdminId !== adminId) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
    }
    if (existing && existing.kind === expectedKind) {
      if (!prior) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      const priorId = prior.id;
      if (!priorId) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      return { id: priorId };
    }
    if (existing && existing.kind !== expectedKind) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);
    }
    const created = await (tx as unknown as Record<string, DynamicDelegate>)[resource.model].create({ data, select: { id: true } });
    const id = String(created.id);
    await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { data: input.data, reason, canonicalHash: canonical, result: { id } } as Prisma.InputJsonValue,
        preview: {},
        result: { id } as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: `DATA_CREATE:${resource.key}`, targetType: resource.model, targetId: id, detail: { reason, requestKey, idempotencyKey: requestKey } },
      tx,
    );
    return { id };
  });
  return { id: result.id, state: { revision: 0 } };
}

export async function updateRecord(actor: SuperActor, resourceKey: string, id: string, input: MutationInput & { expectedRevision: number }): Promise<{ revision: number }> {
  const adminId = await requireAdminSuper(actor);
  const resource = getManagedResource(resourceKey);
  if (CONTENT_UPDATE_ROUTE.has(resource.key)) {
    const reason = requireReason(input.reason);
    const idempotencyKey = requireKey(input.idempotencyKey);
    const updated = await updateManagedContent(actor, resource.key, id, {
      data: input.data,
      reason,
      idempotencyKey,
      expectedRevision: input.expectedRevision,
    });
    return { revision: updated.revision };
  }
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  const data = await validateUpdatePayload(resource, input.data);
  rejectForbiddenRoleMutation(resource, data);
  if (Object.keys(data).length === 0) throw new V5ApiError("VALIDATION_ERROR", "没有可更新字段", 400);
  const canonical = canonicalFingerprint({ resource: resource.key, id, expectedRevision: input.expectedRevision, data });
  const expectedKind = `UPDATE:${resource.key}`;
  const lockKey = `mutate:${resource.key}:${id}`;
  const del = delegateFor(resource.model);

  return prisma.$transaction(async (tx) => {
    if (resource.key === "orders") {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id} FOR UPDATE`;
    }
    await acquireResourceLock(tx, lockKey);
    const existingJob = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
    });
    if (existingJob && existingJob.createdByAdminId !== adminId) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
    }
    const prior = priorMatches(existingJob, expectedKind, adminId, canonical);
    if (existingJob && existingJob.kind === expectedKind) {
      if (!prior || typeof prior.revision !== "number") throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      return { revision: prior.revision };
    }
    if (existingJob && existingJob.kind !== expectedKind) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);

    const row = await (tx as unknown as Record<string, DynamicDelegate>)[resource.model].findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    const current = await tx.managedRecordState.findUnique({
      where: { resource_recordId: { resource: resource.key, recordId: id } },
      select: { revision: true, archivedAt: true, disabledAt: true },
    });
    const revision = current?.revision ?? 0;
    if (revision !== input.expectedRevision) throw new V5ApiError("REVISION_CONFLICT", "记录已被修改，请刷新后重试", 409);
    if (current?.archivedAt) throw new V5ApiError("RECORD_ARCHIVED", "已归档记录不可修改", 409);
    if (current?.disabledAt) throw new V5ApiError("RECORD_DISABLED", "已禁用记录不可修改", 409);
    if (resource.key === "orders") {
      const order = await tx.order.findUnique({
        where: { id },
        select: { status: true, ownerConfirmedAt: true, providerConfirmedAt: true },
      });
      if (!order) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
      const orderFields = new Set(["requestRaw", "serviceType", "district", "timezone"]);
      const touchesOrderFields = Object.keys(data).some((k) => orderFields.has(k));
      if (touchesOrderFields) {
        const editable = order.status === "DRAFT" || order.status === "NEEDS_INFO";
        const unconfirmed = !order.ownerConfirmedAt && !order.providerConfirmedAt;
        if (!editable || !unconfirmed) {
          throw new V5ApiError("ORDER_LOCKED", "订单已进入确认或履约阶段，不可直接编辑该字段；请使用正式变更流程，如需更正已确认信息请提交报告更正。", 409);
        }
      }
    }
    await (tx as unknown as Record<string, DynamicDelegate>)[resource.model].update({ where: { id }, data });
    const next = await tx.managedRecordState.upsert({
      where: { resource_recordId: { resource: resource.key, recordId: id } },
      create: { resource: resource.key, recordId: id, reason, changedByAdminId: adminId, revision: 1 },
      update: { reason, changedByAdminId: adminId, revision: revision + 1 },
      select: { revision: true },
    });
    await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { id, data: input.data, reason, canonicalHash: canonical, result: { revision: next.revision } } as Prisma.InputJsonValue,
        preview: {},
        result: { revision: next.revision } as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: `DATA_UPDATE:${resource.key}`, targetType: resource.model, targetId: id, detail: { reason, revision: next.revision, idempotencyKey: requestKey } },
      tx,
    );
    return { revision: next.revision };
  });
}

async function assertArchiveAllowed(resource: ManagedResource, id: string): Promise<void> {
  if (resource.key === "orders") {
    const order = await prisma.order.findUnique({ where: { id }, select: { status: true } });
    if (!order) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    const active = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"];
    if (active.includes(order.status)) throw new V5ApiError("ORDER_ACTIVE", "活跃订单不可归档", 409);
  }
}

async function assertDisableAllowed(resource: ManagedResource, id: string, actor: SuperActor): Promise<void> {
  if (resource.key === "users") {
    if (id === actor.id) throw new V5ApiError("SELF_DISABLE", "不能禁用当前登录管理员", 409);
    const target = await prisma.user.findUnique({ where: { id }, select: { role: true } });
    if (!target) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    if (target.role === "ADMIN") throw new V5ApiError("PROTECTED_ADMIN", "不能禁用其他管理员账户", 409);
    const activeWork = await prisma.order.count({ where: { ownerId: id, status: { notIn: ["COMPLETED", "ARCHIVED", "CANCELLED"] } } });
    if (activeWork > 0) throw new V5ApiError("ACTIVE_WORKFLOW", "该用户存在进行中的订单，禁用前请先处理", 409, { activeOrders: activeWork });
  }
}

export type StateAction = "archive" | "restore" | "disable" | "enable";

export async function applyState(actor: SuperActor, resourceKey: string, id: string, action: StateAction, input: { reason?: string; idempotencyKey?: string; expectedRevision: number }): Promise<{ revision: number; archivedAt: string | null; disabledAt: string | null }> {
  const adminId = await requireAdminSuper(actor);
  const resource = getManagedResource(resourceKey);
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  if ((action === "archive" || action === "restore") && !resource.canArchive) throw new V5ApiError("ACTION_FORBIDDEN", "该资源不支持归档操作", 400);
  if ((action === "disable" || action === "enable") && !resource.canDisable) throw new V5ApiError("ACTION_FORBIDDEN", "该资源不支持禁用操作", 400);
  if (id === adminId && (action === "disable" || action === "archive")) {
    throw new V5ApiError("SELF_ACTION", "不能对当前登录管理员执行该操作", 409);
  }
  const expectedKind = `STATE_${action.toUpperCase()}:${resource.key}`;
  const canonical = canonicalFingerprint({ resource: resource.key, id, action, expectedRevision: input.expectedRevision });
  const lockKey = `mutate:${resource.key}:${id}`;
  const del = delegateFor(resource.model);

  const outcome = await prisma.$transaction(async (tx) => {
    await acquireResourceLock(tx, lockKey);
    const existingJob = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
    });
    if (existingJob && existingJob.createdByAdminId !== adminId) {
      throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
    }
    const prior = priorMatches(existingJob, expectedKind, adminId, canonical);
    if (existingJob && existingJob.kind === expectedKind) {
      if (!prior) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      return { revision: prior.revision ?? 0, archivedAt: prior.archivedAt ?? null, disabledAt: prior.disabledAt ?? null };
    }
    if (existingJob && existingJob.kind !== expectedKind) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);

    const row = await (tx as unknown as Record<string, DynamicDelegate>)[resource.model].findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    if (action === "archive") await assertArchiveAllowedTx(tx, resource, id);
    if (action === "disable") await assertDisableAllowedTx(tx, resource, id, adminId);

    const existing = await tx.managedRecordState.findUnique({
      where: { resource_recordId: { resource: resource.key, recordId: id } },
      select: { revision: true, archivedAt: true, disabledAt: true },
    });
    const revision = existing?.revision ?? 0;
    if (revision !== input.expectedRevision) throw new V5ApiError("REVISION_CONFLICT", "记录已被修改，请刷新后重试", 409);
    const base = existing ?? { revision: 0, archivedAt: null as Date | null, disabledAt: null as Date | null };
    let archivedAt = base.archivedAt;
    let disabledAt = base.disabledAt;
    if (action === "archive") archivedAt = new Date();
    if (action === "restore") archivedAt = null;
    if (action === "disable") disabledAt = new Date();
    if (action === "enable") disabledAt = null;
    const next = await tx.managedRecordState.upsert({
      where: { resource_recordId: { resource: resource.key, recordId: id } },
      create: { resource: resource.key, recordId: id, reason, changedByAdminId: adminId, revision: 1, archivedAt, disabledAt },
      update: { reason, changedByAdminId: adminId, revision: revision + 1, archivedAt, disabledAt },
      select: { revision: true, archivedAt: true, disabledAt: true },
    });
    const resultJson: PriorMutationResult = { revision: next.revision, archivedAt: next.archivedAt?.toISOString() ?? null, disabledAt: next.disabledAt?.toISOString() ?? null };
    await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { id, action, reason, canonicalHash: canonical, result: { ...resultJson } } as Prisma.InputJsonValue,
        preview: {},
        result: resultJson as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: `DATA_${action.toUpperCase()}:${resource.key}`, targetType: resource.model, targetId: id, detail: { reason, revision: next.revision, idempotencyKey: requestKey } },
      tx,
    );
    return { revision: next.revision, archivedAt: resultJson.archivedAt ?? null, disabledAt: resultJson.disabledAt ?? null };
  });
  if (resource.key === "knowledge-cards") invalidateKnowledge();
  return outcome;
}

async function assertArchiveAllowedTx(tx: Prisma.TransactionClient, resource: ManagedResource, id: string): Promise<void> {
  if (resource.key === "orders") {
    const order = await tx.order.findUnique({ where: { id }, select: { status: true } });
    if (!order) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    if (!TERMINAL_STATUSES.has(order.status)) throw new V5ApiError("ORDER_ACTIVE", "活跃订单不可归档", 409);
    return;
  }
  if (resource.key === "contracts") {
    const contract = await tx.careContractV13.findUnique({ where: { id }, select: { approvalStatus: true, order: { select: { status: true } } } });
    if (!contract) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    if (contract.approvalStatus === "ACTIVE" && !TERMINAL_STATUSES.has(contract.order.status)) {
      throw new V5ApiError("CONTRACT_ACTIVE", "进行中订单的已生效协议不可归档", 409);
    }
  }
}

async function assertDisableAllowedTx(tx: Prisma.TransactionClient, resource: ManagedResource, id: string, adminId: string): Promise<void> {
  if (resource.key !== "users") return;
  if (id === adminId) throw new V5ApiError("SELF_DISABLE", "不能禁用当前登录管理员", 409);
  const target = await tx.user.findUnique({ where: { id }, select: { role: true } });
  if (!target) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
  if (target.role === "ADMIN") throw new V5ApiError("PROTECTED_ADMIN", "不能禁用其他管理员账户", 409);
  const activeWork = await tx.order.count({ where: { ownerId: id, status: { notIn: ["COMPLETED", "ARCHIVED", "CANCELLED"] } } });
  if (activeWork > 0) throw new V5ApiError("ACTIVE_WORKFLOW", "该用户存在进行中的订单，禁用前请先处理", 409, { activeOrders: activeWork });
}

const PREVIEW_TTL_MS = 5 * 60 * 1000;

export interface DeletePreview {
  previewId: string;
  fingerprint: string;
  expiresAt: string;
  affected: Array<{ model: string; count: number; sampleIds: string[] }>;
  restricted: boolean;
}

/** Opaque preview id derived from job id + stored fingerprint; no default fallback key. */
function previewToken(jobId: string, fingerprint: string): string {
  return createHmac("sha256", "preview").update(`${jobId}:${fingerprint}`).digest("hex");
}

function fingerprintsEqual(stored: string, current: string): boolean {
  if (stored.length !== current.length) return false;
  let diff = 0;
  for (let i = 0; i < stored.length; i += 1) diff |= stored.charCodeAt(i) ^ current.charCodeAt(i);
  return diff === 0;
}

function modelDelegate(registry: Record<string, unknown>, modelName: string): DynamicDelegate | null {
  const candidate = registry[modelName.charAt(0).toLowerCase() + modelName.slice(1)];
  if (!candidate || typeof candidate !== "object") return null;
  const del = candidate as Partial<DynamicDelegate>;
  if (!del.count || !del.findMany) return null;
  return del as DynamicDelegate;
}

interface ReferenceMatch {
  model: string;
  count: number;
  sampleIds: string[];
  /** Composite-key signature so staleness detection covers FK tuples. */
  signature: string;
}

/**
 * Resolve incoming foreign-key references to a target row using DMMF metadata.
 * For each referencing relation we map `relationFromFields` (FK columns on the
 * child) to the actual values of `relationToFields` (referenced columns on the
 * target row) - so only the real referencing tuples are matched, composite FKs
 * included. If metadata is incomplete or the target row is missing any required
 * parent column we reject the operation instead of treating it as unreferenced.
 */
async function incomingReferences(
  registry: Record<string, unknown>,
  modelName: string,
  targetRow: Record<string, unknown> | null,
): Promise<ReferenceMatch[]> {
  const models = Prisma.dmmf.datamodel.models;
  const out: ReferenceMatch[] = [];
  if (!targetRow) return out;
  for (const model of models) {
    for (const field of model.fields) {
      if (field.kind !== "object") continue;
      const fromFields = field.relationFromFields ?? [];
      const toFields = field.relationToFields ?? [];
      if (fromFields.length === 0) continue;
      if (field.type.toLowerCase() !== modelName.toLowerCase()) continue;
      // Metadata must line up 1:1; otherwise the relation is unresolved.
      if (toFields.length !== fromFields.length) throw new V5ApiError("REFERENCE_UNRESOLVED", "关联元数据不完整，暂不能删除", 409);
      const where: Record<string, unknown> = {};
      let resolvable = true;
      for (let i = 0; i < fromFields.length; i += 1) {
        const fk = fromFields[i];
        const parentCol = toFields[i];
        if (!fk || !parentCol) { resolvable = false; break; }
        const parentValue = targetRow[parentCol];
        if (parentValue === undefined || parentValue === null) { resolvable = false; break; }
        where[fk] = parentValue;
      }
      if (!resolvable) throw new V5ApiError("REFERENCE_UNRESOLVED", "关联字段无法核对，暂不能删除", 409);
      const del = modelDelegate(registry, model.name);
      if (!del) throw new V5ApiError("REFERENCE_UNRESOLVED", "关联对象无法核对，暂不能删除", 409);
      const count = await del.count({ where });
      if (count > 0) {
        const rows = await del.findMany({ where, take: 5, select: { id: true } });
        out.push({
          model: model.name,
          count,
          sampleIds: rows.map((r) => String(r.id)),
          signature: `${model.name}(${fromFields.join(",")}->${toFields.join(",")})=${count}`,
        });
      }
    }
  }
  return out;
}

/**
 * Delete-preview fingerprint binds: resource, id, catalog revision, the
 * reference signature and the entire private row content. Any out-of-band edit
 * to the row after preview (even with an unchanged ManagedRecordState.revision)
 * therefore flips the fingerprint and reject execution with PREVIEW_STALE.
 */
function computeFingerprint(
  resourceKey: string,
  id: string,
  revision: number,
  row: Record<string, unknown> | null,
  references: ReferenceMatch[],
): string {
  return canonicalFingerprint({
    resource: resourceKey,
    id,
    revision,
    row: row ? sortObjectDeep(row) : null,
    references: references.map((r) => [r.model, r.signature, [...r.sampleIds].sort()]),
  });
}

function sortObjectDeep(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => sortObjectDeep(v));
  if (value instanceof Date) return value.toISOString();
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return sortObjectDeep((value as { toJSON: () => unknown }).toJSON());
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) out[k] = sortObjectDeep(obj[k]);
  return out;
}

interface StoredPreview {
  fingerprint?: string;
  affected?: Array<{ model: string; count: number; sampleIds?: string[] }>;
  restricted?: boolean;
  expiresAt?: string;
}

interface StoredPreviewInput {
  id?: string;
  reason?: string;
  canonicalHash?: string;
  previewId?: string;
}

/** Constant-time equality for opaque preview tokens. */
function tokensEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function previewDelete(actor: SuperActor, resourceKey: CleanupScope, id: string, input: { reason?: string; idempotencyKey?: string }): Promise<BusinessDeletePreview>;
export function previewDelete(actor: SuperActor, resourceKey: string, id: string, input: { reason?: string; idempotencyKey?: string }): Promise<DeletePreview | BusinessDeletePreview>;
export async function previewDelete(actor: SuperActor, resourceKey: string, id: string, input: { reason?: string; idempotencyKey?: string }): Promise<DeletePreview | BusinessDeletePreview> {
  const adminId = await requireAdminSuper(actor);
  if (isBusinessCleanupScope(resourceKey)) {
    return previewBusinessDelete(actor, resourceKey, id, input);
  }
  const resource = getManagedResource(resourceKey);
  if (!resource.canDelete) throw new V5ApiError("DELETE_FORBIDDEN", "该资源不支持删除", 400);
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  const expectedKind = `DELETE_PREVIEW:${resource.key}`;
  const lockKey = `request:${requestKey}`;
  const targetRow = await delegateFor(resource.model).findUnique({ where: { id } });
  if (!targetRow) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
  const references = await incomingReferences(prisma as unknown as Record<string, unknown>, resource.model, targetRow);
  const state = await prisma.managedRecordState.findUnique({ where: { resource_recordId: { resource: resource.key, recordId: id } }, select: { revision: true } });
  const revision = state?.revision ?? 0;
  const fingerprint = computeFingerprint(resource.key, id, revision, targetRow, references);
  const canonicalPayload = canonicalFingerprint({ resource: resource.key, id, reason });

  return prisma.$transaction(async (tx) => {
    await acquireResourceLock(tx, lockKey);
    const existing = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, preview: true, expiresAt: true, result: true },
    });
    if (existing) {
      if (existing.createdByAdminId !== adminId) {
        throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
      }
      if (existing.kind !== expectedKind) {
        throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);
      }
      const storedInput = existing.input as StoredPreviewInput | null;
      const storedPreview = existing.preview as StoredPreview | null;
      if (!storedInput || storedInput.id !== id || storedInput.canonicalHash !== canonicalPayload) {
        throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      }
      if (existing.status !== "PREVIEW") throw new V5ApiError("PREVIEW_USED", "删除预览已被使用，请刷新记录", 409);
      if (!existing.expiresAt || existing.expiresAt.getTime() < Date.now()) throw new V5ApiError("PREVIEW_EXPIRED", "删除预览已过期，请重新预览", 409);
      // Replay the previously issued preview rather than creating a duplicate row.
      const storedFingerprint = storedPreview?.fingerprint;
      if (!storedFingerprint) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      const replayedPreviewId = storedInput.previewId && tokensEqual(storedInput.previewId, `${existing.id}.${previewToken(existing.id, storedFingerprint)}`)
        ? storedInput.previewId
        : `${existing.id}.${previewToken(existing.id, storedFingerprint)}`;
      const replayedExpiresAt = storedPreview?.expiresAt ?? existing.expiresAt?.toISOString() ?? new Date(Date.now() + PREVIEW_TTL_MS).toISOString();
      const replayAffected = storedPreview?.affected ?? [];
      return {
        previewId: replayedPreviewId,
        fingerprint: storedFingerprint,
        expiresAt: replayedExpiresAt,
        affected: replayAffected.map((a) => ({ model: a.model, count: a.count, sampleIds: a.sampleIds ?? [] })),
        restricted: storedPreview?.restricted ?? replayAffected.length > 0,
      };
    }

    const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS);
    const affected = references.map((r) => ({ model: r.model, count: r.count, sampleIds: r.sampleIds }));
    const restricted = affected.length > 0;
    const preview = JSON.parse(JSON.stringify({ affected, restricted, fingerprint, expiresAt: expiresAt.toISOString() })) as Prisma.InputJsonValue;
    const job = await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "PREVIEW",
        createdByAdminId: adminId,
        requestKey,
        input: { id, reason, canonicalHash: canonicalPayload, previewId: "" } as Prisma.InputJsonValue,
        preview,
        expiresAt,
      },
      select: { id: true },
    });
    const previewId = `${job.id}.${previewToken(job.id, fingerprint)}`;
    await tx.dataMaintenanceJob.update({
      where: { id: job.id },
      data: { input: { id, reason, canonicalHash: canonicalPayload, previewId } as Prisma.InputJsonValue },
    });
    await recordAdminAction(
      { adminId, action: `DATA_DELETE_PREVIEW:${resource.key}`, targetType: resource.model, targetId: id, detail: { reason, restricted, affected: affected.map((a) => ({ model: a.model, count: a.count })) } },
      tx,
    );
    return { previewId, fingerprint, expiresAt: expiresAt.toISOString(), affected, restricted };
  });
}

/**
 * Verify that a caller-provided preview token actually corresponds to the
 * stored job id + stored fingerprint. Rejects forged/mismatched signatures.
 */
function verifyPreviewToken(jobId: string, sig: string, fingerprint: string): boolean {
  const expected = previewToken(jobId, fingerprint);
  return tokensEqual(sig, expected);
}

async function lockManagedRow(tx: Prisma.TransactionClient, modelName: string, id: string) {
  const model = Prisma.dmmf.datamodel.models.find((item) => item.name.toLowerCase() === modelName.toLowerCase());
  const idField = model?.fields.find((field) => field.name === "id" && field.isId && !field.isList);
  if (!model || !idField) throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源暂不支持安全删除", 409);
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  // Identifiers come exclusively from generated Prisma metadata, never input.
  const table = Prisma.raw(`${quote(model.schema ?? "public")}.${quote(model.dbName ?? model.name)}`);
  const column = Prisma.raw(quote(idField.dbName ?? idField.name));
  await tx.$queryRaw(Prisma.sql`SELECT ${column} FROM ${table} WHERE ${column} = ${id} FOR UPDATE`);
}

export async function executeDelete(actor: SuperActor, resourceKey: string, id: string, input: { previewId: string; expectedRevision: number; reason?: string; idempotencyKey?: string }): Promise<{ deleted: boolean; jobId: string }> {
  const adminId = await requireAdminSuper(actor);
  if (isBusinessCleanupScope(resourceKey)) {
    const result = await executeBusinessDelete(actor, resourceKey, id, input);
    return { deleted: true, jobId: result.jobId };
  }
  const resource = getManagedResource(resourceKey);
  if (!resource.canDelete) throw new V5ApiError("DELETE_FORBIDDEN", "该资源不支持删除", 400);
  const reason = requireReason(input.reason);
  requireKey(input.idempotencyKey);
  const dot = input.previewId.indexOf(".");
  if (dot <= 0 || dot >= input.previewId.length - 1) throw new V5ApiError("PREVIEW_INVALID", "删除预览无效", 400);
  const jobId = input.previewId.slice(0, dot);
  const sig = input.previewId.slice(dot + 1);
  if (!jobId || !sig) throw new V5ApiError("PREVIEW_INVALID", "删除预览无效", 400);
  const lockKey = `mutate:${resource.key}:${id}`;

  return prisma.$transaction(async (tx) => {
    await acquireResourceLock(tx, lockKey);
    const job = await tx.dataMaintenanceJob.findUnique({ where: { id: jobId } });
    if (!job || job.createdByAdminId !== adminId || job.kind !== `DELETE_PREVIEW:${resource.key}`) {
      throw new V5ApiError("PREVIEW_INVALID", "删除预览不存在", 404);
    }
    const preview = (job.preview ?? {}) as StoredPreview;
    const boundInput = (job.input ?? {}) as StoredPreviewInput;
    if (boundInput.id !== id) throw new V5ApiError("PREVIEW_INVALID", "删除预览不属于当前记录", 409);
    const storedFingerprint = preview.fingerprint;
    if (!storedFingerprint) throw new V5ApiError("PREVIEW_INVALID", "删除预览签名不匹配", 400);
    // Signature must validate against the bound job id and stored fingerprint
    // for every state (not just PREVIEW) - never accept a forged token.
    if (!verifyPreviewToken(job.id, sig, storedFingerprint)) {
      throw new V5ApiError("PREVIEW_INVALID", "删除预览签名不匹配", 400);
    }
    if (job.status === "EXECUTED") {
      const storedResult = (job.result ?? null) as { jobId?: string; deleted?: boolean } | null;
      return { deleted: storedResult?.deleted !== false, jobId: storedResult?.jobId ?? job.id };
    }
    if (job.status !== "PREVIEW") throw new V5ApiError("PREVIEW_USED", "删除预览已被使用", 409);
    if (job.expiresAt && job.expiresAt.getTime() < Date.now()) throw new V5ApiError("PREVIEW_EXPIRED", "删除预览已过期，请重新预览", 409);
    if (preview.affected && preview.affected.length > 0) throw new V5ApiError("DELETE_RESTRICTED", "存在引用记录，禁止删除", 409, { affected: preview.affected });

    const state = await tx.managedRecordState.findUnique({ where: { resource_recordId: { resource: resource.key, recordId: id } }, select: { revision: true } });
    const revision = state?.revision ?? 0;
    if (revision !== input.expectedRevision) throw new V5ApiError("REVISION_CONFLICT", "记录已被修改，请刷新后重试", 409);
    await lockManagedRow(tx, resource.model, id);
    const fullRow = await (tx as unknown as Record<string, DynamicDelegate>)[resource.model].findUnique({ where: { id } });
    if (!fullRow) throw new V5ApiError("NOT_FOUND", "记录不存在", 404);
    const refsNow = await incomingReferences(tx as unknown as Record<string, unknown>, resource.model, fullRow);
    if (refsNow.length > 0) throw new V5ApiError("DELETE_RESTRICTED", "存在引用记录，禁止删除", 409, { affected: refsNow.map((r) => ({ model: r.model, count: r.count, sampleIds: r.sampleIds })) });
    const fingerprintNow = computeFingerprint(resource.key, id, revision, fullRow, refsNow);
    if (!fingerprintsEqual(fingerprintNow, storedFingerprint)) {
      throw new V5ApiError("PREVIEW_STALE", "删除预览与当前数据不一致", 409);
    }

    await (tx as unknown as Record<string, DynamicDelegate>)[resource.model].delete({ where: { id } });
    await tx.managedRecordState.deleteMany({ where: { resource: resource.key, recordId: id } });
    const backup = JSON.parse(JSON.stringify(fullRow)) as Prisma.InputJsonValue;
    await tx.dataMaintenanceJob.update({
      where: { id: job.id },
      data: {
        status: "EXECUTED",
        input: { ...boundInput, id, executionReason: reason, expectedRevision: input.expectedRevision, previewId: input.previewId } as Prisma.InputJsonValue,
        backup,
        result: { deleted: true, jobId: job.id } as Prisma.InputJsonValue,
      },
    });
    await recordAdminAction(
      { adminId, action: `DATA_DELETE:${resource.key}`, targetType: resource.model, targetId: id, detail: { reason, jobId: job.id, idempotencyKey: input.idempotencyKey } },
      tx,
    );
    return { deleted: true, jobId: job.id };
  });
}

const RESTORE_SKIP = /(password|token|secret|hash|cipher|credential|oauth|session|phoneCiphertext|phoneLookupHmac|phoneKeyVersion)/i;

function restoreScalarValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) {
    const dt = new Date(value);
    return Number.isNaN(dt.getTime()) ? value : dt;
  }
  return value;
}

export async function restoreDelete(actor: SuperActor, resourceKey: string, id: string, input: { jobId: string; reason?: string; idempotencyKey?: string }): Promise<{ restored: boolean }> {
  const adminId = await requireAdminSuper(actor);
  if (isBusinessCleanupScope(resourceKey)) {
    const result = await restoreBusinessDelete(actor, resourceKey, id, input);
    return { restored: result.restored };
  }
  const resource = getManagedResource(resourceKey);
  const reason = requireReason(input.reason);
  const requestKey = requireKey(input.idempotencyKey);
  const expectedKind = `RESTORE_DELETE:${resource.key}`;
  const canonical = canonicalFingerprint({ resource: resource.key, id, jobId: input.jobId });
  const lockKey = `mutate:${resource.key}:${id}`;
  const dmmf = Prisma.dmmf.datamodel.models.find((m) => m.name.toLowerCase() === resource.model.toLowerCase());
  if (!dmmf) throw new V5ApiError("RESOURCE_UNSUPPORTED", "该资源暂不支持恢复", 400);

  return prisma.$transaction(async (tx) => {
    await acquireResourceLock(tx, lockKey);
    const existingJob = await tx.dataMaintenanceJob.findUnique({
      where: { requestKey },
      select: { id: true, kind: true, status: true, createdByAdminId: true, input: true, result: true },
    });
    if (existingJob && existingJob.createdByAdminId !== adminId) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它管理员使用", 409);
    if (existingJob && existingJob.kind === expectedKind) {
      const prior = priorMatches(existingJob, expectedKind, adminId, canonical);
      if (!prior) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键载荷不一致", 409);
      return { restored: true };
    }
    if (existingJob && existingJob.kind !== expectedKind) throw new V5ApiError("IDEMPOTENCY_CONFLICT", "幂等键已被其它操作使用", 409);

    const job = await tx.dataMaintenanceJob.findUnique({ where: { id: input.jobId } });
    if (!job || job.createdByAdminId !== adminId || job.kind !== `DELETE_PREVIEW:${resource.key}` || job.status !== "EXECUTED" || !job.backup) {
      throw new V5ApiError("RESTORE_UNAVAILABLE", "没有可恢复的删除备份", 404);
    }
    const relatedJobId = input.jobId;
    const del = (tx as unknown as Record<string, DynamicDelegate>)[resource.model];
    const existing = await del.findUnique({ where: { id }, select: { id: true } });
    if (existing) throw new V5ApiError("RESTORE_CONFLICT", "记录已存在，无法恢复覆盖", 409);

    const boundInput = job.input as { id?: string };
    if (boundInput.id !== id) throw new V5ApiError("RESTORE_CONFLICT", "备份不属于当前记录", 409);
    const backup = job.backup as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    for (const field of dmmf.fields) {
      if (field.kind !== "scalar" && field.kind !== "enum") continue;
      if (RESTORE_SKIP.test(field.name)) continue;
      const scalarValue = restoreScalarValue(backup[field.name]);
      if (scalarValue === undefined) {
        if (field.isRequired && field.hasDefaultValue === false && !field.isUpdatedAt) {
          throw new V5ApiError("RESTORE_INCOMPLETE", "备份缺少必填字段，无法恢复", 409, { field: field.name });
        }
        continue;
      }
      data[field.name] = scalarValue;
    }
    data.id = id;

    // Recheck incoming FKs before restoring
    const refs = await incomingReferences(tx as unknown as Record<string, unknown>, resource.model, backup);
    if (refs.some((r) => r.count > 0)) {
      // Any surviving FK referencing the deleted tuple blocks restore.
      throw new V5ApiError("RESTORE_FK_CONFLICT", "存在对已删除记录的外部引用，无法恢复", 409, { affected: refs.map((r) => ({ model: r.model, count: r.count })) });
    }

    const created = await del.create({ data, select: { id: true } });
    await tx.dataMaintenanceJob.create({
      data: {
        kind: expectedKind,
        status: "DONE",
        createdByAdminId: adminId,
        requestKey,
        input: { id, jobId: relatedJobId, reason, canonicalHash: canonical } as Prisma.InputJsonValue,
        preview: {},
        result: { restored: true, id: String(created.id) } as Prisma.InputJsonValue,
      },
    });
    await tx.dataMaintenanceJob.update({ where: { id: relatedJobId }, data: { status: "RESTORED" } });
    await recordAdminAction(
      { adminId, action: `DATA_RESTORE_DELETE:${resource.key}`, targetType: resource.model, targetId: String(created.id), detail: { reason, jobId: relatedJobId, idempotencyKey: requestKey } },
      tx,
    );
    return { restored: true };
  });
}
