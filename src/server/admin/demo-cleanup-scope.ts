import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { V5ApiError } from "@/lib/auth/guard";

type Db = Prisma.TransactionClient;
export type ScopeRow = { model: string; data: Record<string, unknown> };
export type ScopeBlock = { model: string; count: number; reason: string };
export interface OwnedGraph {
  datasetId: string; userIds: string[]; ownerId: string; sitterId: string;
  rows: ScopeRow[]; buckets: Record<string, string[]>; blocked: ScopeBlock[]; fingerprint: string;
}
interface Delegate {
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  create(args: Record<string, unknown>): Promise<unknown>;
}
const MODELS = Prisma.dmmf.datamodel.models;
// Only the current private business domains. Shared community, published knowledge,
// identity credentials and admin/audit infrastructure are deliberately not roots.
const BUSINESS = new Set([
  "User", "ProviderProfile", "ProviderApplication", "ProviderDocument", "ProviderReviewLog",
  "Pet", "CareEntry", "Reminder", "PetEvent", "Media", "ServiceAddress", "Order",
  "OrderViewPreference", "OrderCancellationRequest", "CareContractV13", "VisitV13",
  "TaskV13", "CaptureTokenV13", "EvidenceV13", "VisitTrackPointV13", "IssueV13",
  "OrderEventV13", "ReportV13", "BillingEntryV13", "VerificationV13", "NotificationV13",
  "Complaint", "ComplaintMessage", "WalletEntry", "AgentSession", "AgentMessage",
  "AgentInteraction", "AgentToolCall", "AgentRun", "OrderAgentContext", "Consent",
  "UsageLog", "KnowledgeSignal", "AnswerReview", "ConflictInbox", "PetCaretaker",
  "IdempotencyRecord", "PetPocketTwin", "PetPocketAsset", "PetCarePostcard",
  "PetMomentSticker", "PetVoiceClip", "PetKeepsakeLetter", "PetPocketMessage", "PetPocketJob",
]);
const ROOT_FIELD: Record<string, string> = {
  ProviderProfile: "userId", ProviderApplication: "applicantId", ProviderDocument: "applicantId", Pet: "ownerId", Media: "ownerId",
  ServiceAddress: "ownerId", Order: "ownerId", AgentSession: "ownerId", WalletEntry: "userId",
};
const PRIVATE_AUTH = new Set(["Session"]);
function model(name: string) {
  const result = MODELS.find(item => item.name === name);
  if (!result || !result.fields.some(field => field.name === "id" && !field.isList)) throw new V5ApiError("UNSUPPORTED_SCOPE", `无法安全处理 ${name}`, 409);
  return result;
}
function delegate(db: Db, name: string): Delegate {
  model(name);
  return (db as unknown as Record<string, Delegate>)[name[0].toLowerCase() + name.slice(1)];
}
function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const item = value as Record<string, unknown>;
  return `{${Object.keys(item).sort().map(key => `${JSON.stringify(key)}:${canonical(item[key])}`).join(",")}}`;
}
function fingerprint(rows: ScopeRow[]) {
  return createHash("sha256").update(canonical([...rows].sort((a, b) => `${a.model}:${a.data.id}`.localeCompare(`${b.model}:${b.data.id}`)))).digest("hex");
}
function foreignOwner(name: string, row: Record<string, unknown>, users: Set<string>): boolean {
  const metadata = model(name);
  const fields = new Set<string>(["ownerId", "userId", "complainantUserId", "respondentUserId", "requestedById", "uploaderId", "sitterId", "applicantId"]);
  for (const relation of metadata.fields) {
    if (relation.kind === "object" && relation.type === "User") {
      for (const field of relation.relationFromFields ?? []) fields.add(field);
    }
  }
  return [...fields].some(field => typeof row[field] === "string" && row[field] !== "" && !users.has(row[field] as string));
}
function relationWhere(relation: Prisma.DMMF.Field, parents: Record<string, unknown>[]) {
  const from = relation.relationFromFields ?? [], to = relation.relationToFields ?? [];
  return parents.flatMap(parent => {
    if (to.some(key => parent[key] === null || parent[key] === undefined)) return [];
    return [Object.fromEntries(from.map((key, index) => [key, parent[to[index]]]))];
  });
}

/** Only exact positively tagged dataset users may be roots. Never follows a
 * child reference upwards to pull a real owner's account into the cleanup. */
export async function collectOwnedGraph(db: Db, datasetId: string, adminId: string): Promise<OwnedGraph> {
  const dataset = await db.demoDataSet.findUnique({ where: { id: datasetId } });
  if (!dataset || dataset.createdByAdminId !== adminId) throw new V5ApiError("FORBIDDEN", "无权维护该数据集", 403);
  const users = await db.user.findMany({ where: { OR: [
    { id: dataset.ownerId, demoKey: `sample:${datasetId}:owner` },
    { id: dataset.providerUserId, demoKey: `sample:${datasetId}:sitter` },
  ] } });
  if (users.length !== 2) throw new V5ApiError("SCOPE_CHANGED", "数据集身份归属已变化，不能清理", 409);
  const userIds = users.map(user => user.id), userSet = new Set(userIds);
  const collected = new Map<string, Map<string, Record<string, unknown>>>();
  collected.set("User", new Map(users.map(user => [user.id, user as unknown as Record<string, unknown>])));
  const blocked: ScopeBlock[] = [];
  const rejected = new Set<string>();
  function add(name: string, records: Record<string, unknown>[]) {
    let added = false;
    const table = collected.get(name) ?? new Map<string, Record<string, unknown>>();
    collected.set(name, table);
    for (const row of records) {
      const id = String(row.id), key = `${name}:${id}`;
      if (table.has(id) || rejected.has(key)) continue;
      if (foreignOwner(name, row, userSet)) {
        rejected.add(key); blocked.push({ model: name, count: 1, reason: "存在其他账号共同参与的记录，不能随本数据集删除" });
      } else { table.set(id, row); added = true; }
    }
    return added;
  }
  for (const [name, field] of Object.entries(ROOT_FIELD)) {
    if (!model(name).fields.some(item => item.name === field)) throw new V5ApiError("UNSUPPORTED_SCOPE", `清理配置与 ${name} 不一致`, 409);
    add(name, await delegate(db, name).findMany({ where: { [field]: { in: userIds } } }));
  }
  for (let changed = true, pass = 0; changed; pass++) {
    if (pass > MODELS.length) throw new V5ApiError("SCOPE_CYCLE", "数据关联无法收敛", 409);
    changed = false;
    for (const meta of MODELS) {
      if (!BUSINESS.has(meta.name) || meta.name === "User" || ROOT_FIELD[meta.name]) continue;
      const clauses = meta.fields.flatMap(relation => {
        if (relation.kind !== "object" || !relation.relationFromFields?.length) return [];
        const parents = collected.get(relation.type);
        return parents?.size ? relationWhere(relation, [...parents.values()]) : [];
      });
      if (clauses.length) changed = add(meta.name, await delegate(db, meta.name).findMany({ where: { OR: clauses } })) || changed;
    }
  }
  const rows = [...collected].flatMap(([name, table]) => [...table.values()].map(data => ({ model: name, data })));
  const graph: OwnedGraph = { datasetId, userIds, ownerId: dataset.ownerId, sitterId: dataset.providerUserId,
    rows, buckets: Object.fromEntries([...collected].map(([name, table]) => [name, [...table.keys()]])), blocked, fingerprint: fingerprint(rows) };
  graph.blocked.push(...await findForeignCascade(db, graph));
  return graph;
}

/** Every incoming FK is checked, including composite/non-id references. A
 * query/configuration failure aborts the preview instead of silently skipping it. */
export async function findForeignCascade(db: Db, graph: OwnedGraph): Promise<ScopeBlock[]> {
  const parents = new Map<string, Record<string, unknown>[]>();
  for (const row of graph.rows) parents.set(row.model, [...(parents.get(row.model) ?? []), row.data]);
  const blocked: ScopeBlock[] = [];
  for (const meta of MODELS) {
    if (PRIVATE_AUTH.has(meta.name)) continue;
    const clauses = meta.fields.flatMap(relation => relation.kind === "object" && relation.relationFromFields?.length
      ? relationWhere(relation, parents.get(relation.type) ?? []) : []);
    if (!clauses.length) continue;
    const records = await delegate(db, meta.name).findMany({ where: { OR: clauses }, select: { id: true } });
    const owned = new Set(graph.buckets[meta.name] ?? []);
    const outside = records.filter(row => !owned.has(String(row.id)));
    if (outside.length) blocked.push({ model: meta.name, count: outside.length, reason: "有清理范围外的关联记录，必须保留或先人工处理" });
  }
  return blocked;
}

/** Child-first deletion order is derived from actual row FK values. Cycles
 * abort before any deletion, rather than relying on broad database cascades. */
function orderedRows(rows: ScopeRow[]): ScopeRow[] {
  const pending = new Map(rows.map(row => [`${row.model}:${row.data.id}`, row]));
  const result: ScopeRow[] = [];
  while (pending.size) {
    let removed = 0;
    for (const [key, candidate] of pending) {
      const hasChild = [...pending.values()].some(child => {
        if (child === candidate) return false;
        return model(child.model).fields.some(relation => {
          if (relation.kind !== "object" || relation.type !== candidate.model || !relation.relationFromFields?.length) return false;
          return relation.relationFromFields.every((field, index) => child.data[field] !== null && child.data[field] !== undefined && child.data[field] === candidate.data[(relation.relationToFields ?? [])[index]]);
        });
      });
      if (!hasChild) { result.push(candidate); pending.delete(key); removed++; }
    }
    if (!removed) throw new V5ApiError("SCOPE_CYCLE", "存在循环关联，未执行删除，请人工处理", 409);
  }
  return result;
}
export async function deleteOwnedGraph(db: Db, graph: OwnedGraph) {
  if (graph.blocked.length) throw new V5ApiError("SCOPE_SHARED", "存在范围外记录，不能执行清理", 409, graph.blocked);
  const ordered = orderedRows(graph.rows);
  // Sessions are never included in backups or restored as live credentials.
  await db.session.deleteMany({ where: { userId: { in: graph.userIds } } });
  for (const row of ordered) await delegate(db, row.model).deleteMany({ where: { id: row.data.id } });
}
export async function restoreOwnedRows(db: Db, rows: ScopeRow[]) {
  const ordered = orderedRows(rows).reverse();
  for (const row of ordered) {
    const metadata = model(row.model), data: Record<string, unknown> = {};
    for (const field of metadata.fields) {
      if (field.kind === "object" || !(field.name in row.data)) continue;
      const value = row.data[field.name];
      data[field.name] = field.type === "DateTime" && typeof value === "string" ? new Date(value) : value;
    }
    if (row.model === "CaptureTokenV13" && "expiresAt" in data) data.expiresAt = new Date(0);
    await delegate(db, row.model).create({ data });
  }
}
