"use client";

import Link from "next/link";
import { ManagedDomainEntry } from "./ManagedDomainEntry";
import { AdminDemoConsole } from "./AdminDemoConsole";
import { DataHealthPanel } from "./DataHealthPanel";
import { StorageCleanupPanel } from "./StorageCleanupPanel";
import { ManagedRecordRelations, ManagedFileViewer } from "./ManagedRecordTools";
import { AdminManagedOperations } from "./AdminManagedOperations";
import AdminPermanentDelete from "./AdminPermanentDelete";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminRequest, displayDate } from "./client";

type FieldType = "text" | "textarea" | "number" | "boolean" | "json" | "datetime" | "select" | "relation";

interface CatalogOption { value: string; label: string }
interface CatalogField {
  key: string; label: string; type: FieldType;
  required?: boolean; options?: CatalogOption[]; resource?: string; readOnly?: boolean;
  /** Only writable at create time; server rejects this field on update. */
  createOnly?: boolean;
}
interface CatalogColumn { key: string; label: string; type?: string }
export interface CatalogResource {
  key: string; label: string; group: string; model: string; titleField: string;
  searchFields: string[]; columns: CatalogColumn[]; fields: CatalogField[];
  canCreate: boolean; canArchive: boolean; canDisable: boolean; canDelete: boolean;
  domain?: string;
}

interface ListRow { id: string; values: Record<string, unknown>; state: { archivedAt: string | null; disabledAt: string | null; revision: number } }
interface ListResult { resource: string; items: ListRow[]; total: number; page: number; pageSize: number; sortKey: string; sortDir: "asc" | "desc" }
interface DetailActions { canUpdate: boolean; canArchive: boolean; canRestore: boolean; canDisable: boolean; canEnable: boolean; canDelete: boolean }
export interface DetailResult {
  resource: string; metadata: CatalogResource; id: string; values: Record<string, unknown>;
  state: { archivedAt: string | null; disabledAt: string | null; revision: number };
  actions: DetailActions; domain?: string;
}
export interface DeletePreview {
  previewId: string; fingerprint: string; expiresAt: string;
  affected: Array<{ model: string; count: number; sampleIds: string[] }>;
  restricted: boolean;
  blocked?: Array<{ model: string; reason: string; count: number }>;
  retained?: Array<{ model: string; count: number; note: string }>;
  expectedRevision?: number;
  scope?: string;
  linkedOrderId?: string;
}

const PAGE_SIZES = [10, 20, 50, 100] as const;

export function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

/** Flatten a JSON value to a compact, read-only preview without rendering raw json input. */
function summarizeJson(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `数组（${value.length} 项）`;
  if (typeof value === "object") return `对象（${Object.keys(value as Record<string, unknown>).length} 个字段）`;
  return "—";
}

function displayValue(field: CatalogField | undefined, raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  if (field) {
    if (field.type === "boolean") return raw === true ? "是" : raw === false ? "否" : String(raw);
    if (field.type === "datetime") return displayDate(typeof raw === "string" ? raw : null);
    if (field.type === "select") {
      const opt = field.options?.find((o) => o.value === String(raw));
      return opt ? opt.label : String(raw);
    }
    if (field.type === "json") return summarizeJson(raw);
  }
  return typeof raw === "string" ? raw : summarizeJson(raw);
}

function rowsLabel(row: ListRow): string {
  if (row.state.archivedAt) return "已归档";
  if (row.state.disabledAt) return "已禁用";
  return "正常";
}

export function AdminDataManager({ role }: { role: "REVIEWER" | "SUPPORT" | "SUPER" }) {
  const [tab, setTab] = useState<"data" | "demo" | "storage">("data");
  if (role !== "SUPER") {
    return <div className="admin-alert error" role="alert">仅超级管理员可访问全业务数据管理。</div>;
  }
  return <>
    <div className="admin-page-heading"><div><p className="admin-eyebrow">超级管理员</p><h1>全业务数据管理</h1><p className="admin-muted">按资源目录查看、编辑与维护全站业务数据，所有写操作均需原因与幂等键并留痕。</p></div><span className="admin-badge brand">SUPER · 全量数据</span></div>
    <div className="admin-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === "data"} className={`admin-tab${tab === "data" ? " active" : ""}`} onClick={() => setTab("data")}>全业务数据管理</button>
      <button type="button" role="tab" aria-selected={tab === "demo"} className={`admin-tab${tab === "demo" ? " active" : ""}`} onClick={() => setTab("demo")}>演示控制台</button>
      <button type="button" role="tab" aria-selected={tab === "storage"} className={`admin-tab${tab === "storage" ? " active" : ""}`} onClick={() => setTab("storage")}>无引用文件清理</button>
    </div>
    {tab === "data" ? <DataTab /> : tab === "demo" ? <AdminDemoConsole /> : <StorageCleanupPanel />}
  </>;
}

// -----------------------------------------------------------------------------
// Data management tab
// -----------------------------------------------------------------------------

function DataTab() {
  const [operationReason, setOperationReason] = useState("");
  const [restoreTargetId, setRestoreTargetId] = useState("");
  const attempts = useRef(new Map<string, string>());
  function attemptKey(operation: string, payload: unknown) {
    const signature = JSON.stringify([operation, payload]);
    let key = attempts.current.get(signature);
    if (!key) { key = crypto.randomUUID(); attempts.current.set(signature, key); }
    return key;
  }
  const [resources, setResources] = useState<CatalogResource[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");

  const [group, setGroup] = useState("");
  const [resourceKey, setResourceKey] = useState("");

  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [sortKey, setSortKey] = useState("");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);

  const [list, setList] = useState<ListResult | null>(null);
  const [listError, setListError] = useState("");
  const [listLoading, setListLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  // Internal back-stack: each entry captures the focused record AND the list
  // context (filters/paging/sort/scroll) so 返回上一记录 can fully restore it.
  interface FocusContext {
    resource: string;
    group: string;
    id: string;
    search: string;
    appliedSearch: string;
    page: number;
    pageSize: number;
    sortKey: string;
    sortDir: "asc" | "desc";
    scrollY: number;
  }
  const [stack, setStack] = useState<FocusContext[]>([]);
  const [focusedRecord, setFocusedRecord] = useState<{ resource: string; id: string } | null>(null);
  const initialUrlRef = useRef<string | null>(null);

  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [pending, setPending] = useState(false);

  const listController = useRef<AbortController | null>(null);
  const detailController = useRef<AbortController | null>(null);

  // Load catalog once.
  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true); setCatalogError("");
    adminRequest<{ resources: CatalogResource[] }>("/api/admin/data")
      .then((data) => {
        if (cancelled) return;
        setResources(data.resources);
        const firstGroup = data.resources[0]?.group ?? "";
        setGroup((prev) => prev || firstGroup);
      })
      .catch((reason: unknown) => { if (!cancelled) setCatalogError(errorMessage(reason, "加载数据目录失败")); })
      .finally(() => { if (!cancelled) setCatalogLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const groups = useMemo(() => Array.from(new Set(resources.map((r) => r.group))), [resources]);
  const groupResources = useMemo(() => resources.filter((r) => r.group === group), [resources, group]);
  const resource = useMemo(() => resources.find((r) => r.key === resourceKey) ?? null, [resources, resourceKey]);

  // Auto-select first resource when a group is chosen and the current key is invalid.
  useEffect(() => {
    if (groupResources.length === 0) { setResourceKey(""); return; }
    if (!groupResources.some((r) => r.key === resourceKey)) {
      setResourceKey(groupResources[0].key);
      setSortKey(""); setPage(1); setSearch(""); setAppliedSearch("");
    }
  }, [groupResources, resourceKey]);

  // Snapshot the current list context and push it before navigating away.
  const snapshotContext = useCallback((): FocusContext | null => {
    if (!focusedRecord) return null;
    return {
      resource: focusedRecord.resource,
      group,
      id: focusedRecord.id,
      search,
      appliedSearch,
      page,
      pageSize,
      sortKey,
      sortDir,
      scrollY: typeof window === "undefined" ? 0 : window.scrollY,
    };
  }, [focusedRecord, group, search, appliedSearch, page, pageSize, sortKey, sortDir]);

  // Rewrite URL in place so a refresh re-opens the same record without
  // touching browser history. Next.js state is preserved via replaceState's
  // own history entry, which we never need to read back ourselves.
  const syncUrl = useCallback((res: string | null, id: string | null) => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (res) url.searchParams.set("resource", res); else url.searchParams.delete("resource");
    if (res && id) url.searchParams.set("recordId", id); else url.searchParams.delete("recordId");
    const next = url.pathname + (url.search ? `?${url.searchParams.toString()}` : "");
    const href = next + url.hash;
    if (href !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(window.history.state, "", href);
    }
  }, []);

  const loadList = useCallback((signal: AbortSignal) => {
    if (!resourceKey) return;
    setListLoading(true); setListError("");
    const params = new URLSearchParams();
    if (appliedSearch) params.set("search", appliedSearch);
    if (sortKey) { params.set("sortKey", sortKey); params.set("sortDir", sortDir); }
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    adminRequest<ListResult>(`/api/admin/data/${encodeURIComponent(resourceKey)}?${params.toString()}`, { signal })
      .then((data) => { if (!signal.aborted) setList(data); })
      .catch((reason: unknown) => { if (!signal.aborted) setListError(errorMessage(reason, "加载列表失败")); })
      .finally(() => { if (!signal.aborted) setListLoading(false); });
  }, [resourceKey, appliedSearch, sortKey, sortDir, page, pageSize]);

  useEffect(() => {
    if (!resourceKey) { setList(null); return; }
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    loadList(controller.signal);
    return () => controller.abort();
  }, [resourceKey, appliedSearch, sortKey, sortDir, page, pageSize, refreshNonce, loadList]);

  // Sidebar resource selection resets the back-stack and the focused record.
  function selectResource(key: string) {
    setStack([]);
    setFocusedRecord(null);
    setResourceKey(key);
    setSortKey(""); setSearch(""); setAppliedSearch(""); setPage(1);
    setDetail(null); setDetailError("");
    syncUrl(key || null, null);
  }

  function onSort(key: string) {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
    setPage(1);
  }

  function refreshAll() { setRefreshNonce((n) => n + 1); }

  const openDetail = useCallback(async (id: string, targetResourceKey?: string): Promise<boolean> => {
    const resKey = targetResourceKey ?? resourceKey;
    if (!resKey) return false;
    detailController.current?.abort();
    const controller = new AbortController();
    detailController.current = controller;
    setDetailLoading(true); setDetailError(""); setDetail(null);
    setFocusedRecord({ resource: resKey, id });
    syncUrl(resKey, id);
    try {
      const data = await adminRequest<DetailResult>(`/api/admin/data/${encodeURIComponent(resKey)}/${encodeURIComponent(id)}`, { signal: controller.signal });
      if (!controller.signal.aborted) setDetail(data);
      return true;
    } catch (reason) {
      if (!controller.signal.aborted) setDetailError(errorMessage(reason, "加载详情失败"));
      return false;
    } finally {
      if (!controller.signal.aborted) setDetailLoading(false);
    }
  }, [resourceKey, syncUrl]);

  const reloadDetail = useCallback((id: string) => { void openDetail(id); }, [openDetail]);

  /**
   * Cross-record navigation entry point used by the data-health panel, managed
   * relations and URL deep-links. The old focus is captured in the back-stack
   * preserved across the resource switch. Sidebar resource switching does NOT
   * call this. Blocked while a write is pending so we never leak edits.
   */
  const navigateToRecord = useCallback((targetResourceKey: string, targetId: string) => {
    if (pending) { setActionError("请等待当前操作完成后再切换记录"); return; }
    const target = resources.find((item) => item.key === targetResourceKey);
    if (!target) { setActionError("该类记录的管理入口暂不可用"); return; }
    const snapshot = snapshotContext();
    if (snapshot) setStack((prev) => [...prev, snapshot]);
    if (group !== target.group) setGroup(target.group);
    if (resourceKey !== target.key) {
      setResourceKey(target.key);
      setSortKey(""); setSearch(""); setAppliedSearch(""); setPage(1);
    }
    setDetail(null); setDetailError("");
    void openDetail(targetId, target.key);
  }, [pending, resources, snapshotContext, group, resourceKey, openDetail]);

  /**
   * Restore the previous focus + list context. Internal navigation only.
   * Side effects run OUTSIDE the setStack updater so React StrictMode's
   * double-invocation of state updaters cannot replay openDetail / scroll.
   */
  function goBack() {
    if (stack.length === 0) return;
    if (pending) { setActionError("请等待当前操作完成后再返回"); return; }
    const targetEntry = stack[stack.length - 1];
    setStack(stack.slice(0, -1));
    setGroup(targetEntry.group);
    setResourceKey(targetEntry.resource);
    setSearch(targetEntry.search);
    setAppliedSearch(targetEntry.appliedSearch);
    setPage(targetEntry.page);
    setPageSize(targetEntry.pageSize);
    setSortKey(targetEntry.sortKey);
    setSortDir(targetEntry.sortDir);
    setDetail(null); setDetailError("");
    void openDetail(targetEntry.id, targetEntry.resource).then(() => {
      if (typeof window !== "undefined") window.scrollTo({ top: targetEntry.scrollY });
    });
  }

  function afterAction(message: string, id?: string) {
    attempts.current.clear();
    setNotice(message); setActionError("");
    refreshAll();
    if (id) reloadDetail(id);
  }

  async function submitCreate(form: HTMLFormElement) {
    if (!resource || !resource.canCreate) return;
    const reason = String(new FormData(form).get("reason") || "").trim();
    if (reason.length < 3) { setActionError("请填写至少 3 个字的新建说明"); return; }
    setPending(true); setActionError(""); setNotice("");
    const payload = collectPayload(resource, form, true);
    if (payload.error) { setActionError(payload.error); setPending(false); return; }
    try {
      const result = await adminRequest<{ id: string }>(`/api/admin/data/${encodeURIComponent(resource.key)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: payload.data, reason, idempotencyKey: attemptKey("create", { resource: resource.key, data: payload.data, reason }) }),
      });
      afterAction(`已新建 ${resource.label} 记录`);
      form.reset();
      if (result.id) reloadDetail(result.id);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "新建失败"));
    } finally {
      setPending(false);
    }
  }

  async function submitUpdate(form: HTMLFormElement) {
    if (!resource || !detail) return;
    const reason = String(new FormData(form).get("reason") || "").trim();
    if (reason.length < 3) { setActionError("请填写至少 3 个字的修改原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    const payload = collectPayload(resource, form, false);
    if (payload.error) { setActionError(payload.error); setPending(false); return; }
    if (Object.keys(payload.data).length === 0) { setActionError("没有需要提交的字段变更"); setPending(false); return; }
    try {
      await adminRequest(`/api/admin/data/${encodeURIComponent(resource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: payload.data, reason, idempotencyKey: attemptKey("update", { resource: resource.key, id: detail.id, data: payload.data, reason, revision: detail.state.revision }), expectedRevision: detail.state.revision }),
      });
      afterAction("记录已保存并留痕", detail.id);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "保存失败"));
    } finally {
      setPending(false);
    }
  }

  async function stateAction(action: "archive" | "restore" | "disable" | "enable") {
    if (!resource || !detail) return;
    const labelMap: Record<typeof action, string> = { archive: "归档", restore: "恢复归档", disable: "禁用", enable: "启用" };
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      await adminRequest(`/api/admin/data/${encodeURIComponent(resource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, reason: reason.trim(), idempotencyKey: attemptKey(action, { resource: resource.key, id: detail.id, reason, revision: detail.state.revision }), expectedRevision: detail.state.revision }),
      });
      afterAction(`${resource.label} 已${labelMap[action]}`, detail.id);
    } catch (reason2) {
      setActionError(errorMessage(reason2, `操作失败`));
    } finally {
      setPending(false);
    }
  }

  // Restore deep-link ?resource=&recordId= after the catalog is loaded.
  // Runs once per unique URL; validates against the catalog before selecting.
  useEffect(() => {
    if (catalogLoading || catalogError || resources.length === 0) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const rawRes = params.get("resource");
    const rawId = params.get("recordId");
    const sig = `${rawRes ?? ""}|${rawId ?? ""}`;
    if (!rawRes) { initialUrlRef.current = sig; return; }
    if (initialUrlRef.current !== null) return;
    initialUrlRef.current = sig;
    const target = resources.find((item) => item.key === rawRes);
    if (!target) { syncUrl(null, null); return; }
    setGroup(target.group);
    setResourceKey(target.key);
    if (rawId) { void openDetail(rawId, target.key); }
    // Only re-run once per load; subsequent navigations use syncUrl directly.
  }, [catalogLoading, catalogError, resources, openDetail, syncUrl]);

  const [preview, setPreview] = useState<DeletePreview | null>(null);

  async function previewDeleteAction() {
    if (!resource || !detail) return;
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的删除说明"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      const data = await adminRequest<DeletePreview>(`/api/admin/data/${encodeURIComponent(resource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "PREVIEW_DELETE", reason: reason.trim(), idempotencyKey: attemptKey("preview", { resource: resource.key, id: detail.id, reason }) }),
      });
      setPreview(data);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "生成删除预览失败"));
    } finally {
      setPending(false);
    }
  }

  async function executeDeleteAction() {
    if (!resource || !detail || !preview) return;
    if (preview.blocked && preview.blocked.length > 0) { setActionError("存在受限记录，禁止清理"); return; }
    if (preview.restricted && (!preview.blocked || preview.blocked.length === 0) && (!preview.scope || !["orders", "conversations", "users"].includes(preview.scope))) {
      setActionError("存在引用记录，禁止删除"); return;
    }
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的删除原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      const receipt = await adminRequest<{ jobId: string }>(`/api/admin/data/${encodeURIComponent(resource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "EXECUTE_DELETE", previewId: preview.previewId, expectedRevision: detail.state.revision, reason: reason.trim(), idempotencyKey: attemptKey("delete", { resource: resource.key, id: detail.id, previewId: preview.previewId, reason }) }),
      });
      setRestoreJobId(receipt.jobId); setRestoreTargetId(detail.id);
      try { localStorage.setItem(`admin-delete-receipt:${resource.key}`, JSON.stringify({ jobId: receipt.jobId, id: detail.id })); } catch { /* optional convenience */ }
      setPreview(null);
      setDetail(null);
      afterAction(`${resource.label} 已删除，可在维护任务中恢复`);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "删除失败"));
    } finally {
      setPending(false);
    }
  }

  const [restoreJobId, setRestoreJobId] = useState("");
  const [recoveryReceipts, setRecoveryReceipts] = useState<Array<{ jobId: string; recordId: string; createdAt: string; purgePending?: boolean }>>([]);
  // Child-domain (AdminPermanentDelete) write-in-flight signal, merged with
  // `pending` for submit disabling and control operations.
  const [purgeBusy, setPurgeBusy] = useState(false);
  useEffect(() => {
    setOperationReason(""); setRestoreJobId(""); setRestoreTargetId("");
  }, [resourceKey]);
  useEffect(() => {
    setRecoveryReceipts([]);
    if (!resourceKey) return;
    const controller = new AbortController();
    adminRequest<{ receipts: Array<{ kind: string; jobId: string; recordId: string; createdAt: string; purgePending?: boolean }> }>(`/api/admin/maintenance-receipts?resource=${encodeURIComponent(resourceKey)}`, { signal: controller.signal })
      .then(({ receipts }) => {
        if (controller.signal.aborted) return;
        const items = receipts.filter((item) => item.kind === "DELETE");
        setRecoveryReceipts(items);
        setRestoreJobId(items[0]?.jobId ?? "");
        setRestoreTargetId(items[0]?.recordId ?? "");
      })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setActionError(errorMessage(reason, "加载恢复任务失败")); });
    return () => controller.abort();
  }, [resourceKey, refreshNonce]);
  async function restoreDeleteAction() {
    if (!resource || !restoreJobId.trim()) { setActionError("请填写删除任务编号后再恢复"); return; }
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的恢复原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      const id = restoreTargetId || detail?.id;
      if (!id) { setActionError("请填写待恢复的原记录编号"); return; }
      await adminRequest(`/api/admin/data/${encodeURIComponent(resource.key)}/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "RESTORE_DELETE", jobId: restoreJobId.trim(), reason: reason.trim(), idempotencyKey: attemptKey("restore-delete", { resource: resource.key, id, jobId: restoreJobId.trim(), reason }) }),
      });
      afterAction("记录已从删除备份恢复");
      setRestoreJobId(""); setRestoreTargetId("");
      try { localStorage.removeItem(`admin-delete-receipt:${resource.key}`); } catch { /* optional convenience */ }
    } catch (reason2) {
      setActionError(errorMessage(reason2, "恢复失败"));
    } finally {
      setPending(false);
    }
  }

  if (catalogLoading) return <section className="admin-panel"><p className="admin-empty" role="status">正在加载数据目录…</p></section>;
  if (catalogError) return <section className="admin-panel"><p className="admin-alert error" role="alert">{catalogError}</p></section>;
  if (resources.length === 0) return <section className="admin-panel"><p className="admin-empty">暂无可管理的资源</p></section>;

  const totalPages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const domain = resource?.domain;

  return <><DataHealthPanel onOpenRecord={(key, id) => navigateToRecord(key, id)} /><div className="admin-workspace-grid">
    <section className="admin-panel">
      <div className="admin-toolbar">
        <label className="admin-field" style={{ flex: "0 0 165px" }}>分组<select value={group} disabled={pending || detailLoading} onChange={(event) => { if (pending || detailLoading) return; setStack([]); setFocusedRecord(null); setGroup(event.target.value); }}>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select></label>
        <label className="admin-field" style={{ flex: "1 1 200px" }}>资源<select value={resourceKey} disabled={pending || detailLoading} onChange={(event) => { if (pending || detailLoading) return; selectResource(event.target.value); }}>{groupResources.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
        <label className="admin-field" style={{ flex: "1 1 180px" }}>搜索<input value={search} placeholder={resource?.searchFields.map((key) => resource.fields.find(f => f.key === key)?.label || resource.columns.find(c => c.key === key)?.label || "关键词").join("、") || "关键词"} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { setPage(1); setAppliedSearch(search.trim()); } }} /></label>
        <button type="button" className="admin-button" disabled={listLoading} onClick={() => { setPage(1); setAppliedSearch(search.trim()); }}>搜索</button>
        <button type="button" className="admin-button" disabled={listLoading} onClick={() => { setSearch(""); setAppliedSearch(""); setPage(1); }}>清空</button>
        <button type="button" className="admin-button" disabled={stack.length === 0 || detailLoading || pending} onClick={goBack}>返回上一记录</button>
      </div>
      <div className="admin-panel-heading"><h2>{resource?.label ?? "数据"}</h2><span className="admin-muted">共 {list?.total ?? 0} 条 · 第 {list?.page ?? page}/{totalPages} 页</span></div>
      {domain && <p className="admin-alert">{domain}</p>}
      {listError && <p className="admin-alert error" role="alert">{listError}</p>}
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr>
        {resource?.columns.map((col) => {
          const active = list?.sortKey === col.key;
          return <th key={col.key} aria-sort={active ? (list?.sortDir === "asc" ? "ascending" : "descending") : "none"}>
            <button type="button" className="admin-sort-button" onClick={() => onSort(col.key)}>{col.label}{active ? <span>{list?.sortDir === "asc" ? " ▲" : " ▼"}</span> : null}</button>
          </th>;
        })}
        <th>状态</th><th>操作</th>
      </tr></thead><tbody>
        {(list?.items ?? []).map((row) => <tr key={row.id}>
          {resource?.columns.map((col) => <td key={col.key}>{renderCell(resource, col, row)}</td>)}
          <td><span className={`admin-badge${row.state.archivedAt || row.state.disabledAt ? " attention" : ""}`}>{rowsLabel(row)}</span></td>
          <td><button type="button" className="admin-button" disabled={detailLoading || pending} onClick={() => { if (pending) { setActionError("请等待当前操作完成后再切换记录"); return; } void openDetail(row.id); }}>详情</button></td>
        </tr>)}
      </tbody></table></div>
      {listLoading && <p className="admin-empty" role="status">正在加载…</p>}
      {!listLoading && list && list.items.length === 0 && <p className="admin-empty">没有符合条件的记录</p>}
      <div className="admin-pager">
        <span>共 {list?.total ?? 0} 条</span>
        <span className="admin-pager-number">
          <label className="admin-page-size">每页<select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}>{PAGE_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
          <button type="button" className="admin-button" disabled={listLoading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</button>
          <button type="button" className="admin-button" disabled={listLoading || page >= totalPages} onClick={() => setPage((p) => p + 1)}>下一页</button>
        </span>
      </div>
    </section>

    <section className="admin-panel">
      {notice && <p className="admin-alert" role="status">{notice}</p>}
      {actionError && <p className="admin-alert error" role="alert">{actionError}</p>}
      <label className="admin-field">维护操作原因（归档、启停、删除、恢复共用）<input value={operationReason} onChange={event => setOperationReason(event.target.value)} minLength={3} maxLength={1000} placeholder="说明操作原因，至少 3 字" /></label>
      {recoveryReceipts.length > 0 && <section className="admin-section"><h3>从服务端备份恢复</h3><p className="admin-muted">可恢复任务由服务器保存，切换浏览器后仍可查找。</p><label className="admin-field">选择删除记录<select value={restoreJobId} onChange={event => { const receipt = recoveryReceipts.find(item => item.jobId === event.target.value); setRestoreJobId(receipt?.jobId ?? ""); setRestoreTargetId(receipt?.recordId ?? ""); }}>{recoveryReceipts.map(item => <option key={item.jobId} value={item.jobId}>{displayDate(item.createdAt)} · {item.recordId}{item.purgePending ? "（未清完，可续）" : ""}</option>)}</select></label><button className="admin-button" disabled={pending || purgeBusy || !restoreTargetId || recoveryReceipts.some(item => item.jobId === restoreJobId && item.purgePending === true)} onClick={() => void restoreDeleteAction()}>从备份恢复</button></section>}
      {recoveryReceipts.length > 0 && <AdminPermanentDelete
        key={restoreJobId}
        resource={resourceKey}
        recordId={restoreTargetId}
        jobId={restoreJobId}
        reason={operationReason}
        onBusyChange={setPurgeBusy}
        onPurged={() => {
          const purgedJobId = restoreJobId;
          setRecoveryReceipts(prev => prev.filter(item => item.jobId !== purgedJobId));
          setRestoreJobId(""); setRestoreTargetId("");
          setNotice("记录已彻底删除，不可恢复");
          setActionError("");
          refreshAll();
        }}
      />}
      {detailLoading && <p className="admin-empty" role="status">正在加载记录详情…</p>}
      {detailError && <p className="admin-alert error" role="alert">{detailError}</p>}
      {resource?.canCreate && <CreateForm resource={resource} pending={pending} onSubmit={submitCreate} />}
      {!detail && resource && <AdminManagedOperations
        key={resource.key}
        resource={resource.key}
        recordId=""
        revision={0}
        values={{}}
        onChanged={(newId) => { refreshAll(); if (newId) { reloadDetail(newId); afterAction(`已新建 ${resource.label} 记录`, newId); } else { afterAction(`已更新 ${resource.label} 列表`); } }}
      />}
      {!detail && !detailLoading && <p className="admin-empty">选择列表中记录的“详情”以查看与维护</p>}
      {detail && <DetailPanel
        resource={detail.metadata}
        detail={detail}
        pending={pending}
        canGoBack={stack.length > 0}
        navigationLocked={pending || detailLoading}
        preview={preview}
        onNavigate={(key, id) => navigateToRecord(key, id)}
        onBack={goBack}
        onUpdate={submitUpdate}
        onState={stateAction}
        onPreviewDelete={previewDeleteAction}
        onExecuteDelete={executeDeleteAction}
        onRefresh={() => { refreshAll(); if (detail) reloadDetail(detail.id); }}
        onResetPreview={() => setPreview(null)}
        restoreJobId={restoreJobId}
        setRestoreJobId={setRestoreJobId}
        onRestore={restoreDeleteAction}
      />}
    </section>
  </div></>;
}

function renderCell(resource: CatalogResource, col: CatalogColumn, row: ListRow) {
  const field = resource.fields.find((f) => f.key === col.key);
  const raw = row.values[col.key];
  if (col.type === "datetime") return <time>{displayDate(typeof raw === "string" ? raw : null)}</time>;
  return <span>{displayValue(field, raw)}</span>;
}

interface CollectResult { data: Record<string, unknown>; error?: string }

/** Read form fields into a typed payload. Empty/unchanged omitted so updates stay minimal. */
export function collectPayload(resource: CatalogResource, form: HTMLFormElement, creating: boolean): CollectResult {
  const data: Record<string, unknown> = {};
  const formData = new FormData(form);
  for (const field of resource.fields) {
    // createOnly fields are accepted only on create; omit them entirely on update.
    if (field.createOnly && !creating) continue;
    if (field.readOnly && !(creating && field.createOnly)) continue;
    const inputName = `f_${field.key}`;
    if (!formData.has(inputName)) continue;
    const raw = formData.get(inputName);
    if (field.type === "boolean") {
      const value = raw === "on" || raw === "true";
      data[field.key] = value;
      continue;
    }
    const text = typeof raw === "string" ? raw : "";
    if (text === "") {
      if (creating && !field.required) continue;
      if (!creating) continue;
      data[field.key] = null;
      continue;
    }
    if (field.type === "number") {
      const num = Number(text);
      if (!Number.isFinite(num)) return { data, error: `${field.label} 必须是数字` };
      data[field.key] = num;
      continue;
    }
    if (field.type === "json") {
      try { data[field.key] = JSON.parse(text) as unknown; }
      catch { return { data, error: `${field.label} 的 JSON 格式不正确` }; }
      continue;
    }
    if (field.type === "datetime") {
      const date = new Date(text);
      if (Number.isNaN(date.getTime())) return { data, error: `${field.label} 的时间格式不正确` };
      data[field.key] = date.toISOString();
      continue;
    }
    data[field.key] = text;
  }
  return { data };
}

function FieldInput({ field, value }: { field: CatalogField; value: unknown }) {
  const name = `f_${field.key}`;
  const required = field.required === true;
  if (field.readOnly) return null;
  if (field.type === "relation") {
    return <label className="admin-field">{field.label}{field.resource ? <Link className="admin-badge trust" href={`/admin/data?resource=${encodeURIComponent(field.resource)}`} style={{ width: "fit-content" }}>查看 {field.resource}</Link> : null}<input name={name} defaultValue={typeof value === "string" ? value : ""} placeholder={field.resource ? `关联 ${field.resource} 记录 ID` : "记录 ID"} required={required} /></label>;
  }
  if (field.type === "select") return <SelectFieldInput field={field} value={value} name={name} required={required} />;
  if (field.type === "boolean") {
    return <label className="admin-record-check"><input type="checkbox" name={name} defaultChecked={value === true} />{field.label}</label>;
  }
  if (field.type === "textarea") return <label className="admin-field">{field.label}<textarea name={name} defaultValue={typeof value === "string" ? value : ""} required={required} /></label>;
  if (field.type === "json") {
    const initial = value === undefined || value === null ? "" : JSON.stringify(value, null, 2);
    return <label className="admin-field">{field.label}（JSON）<textarea name={name} defaultValue={initial} required={required} spellCheck={false} /></label>;
  }
  if (field.type === "datetime") {
    return <label className="admin-field">{field.label}<input type="datetime-local" name={name} defaultValue={toLocalInput(value)} required={required} /></label>;
  }
  if (field.type === "number") {
    return <label className="admin-field">{field.label}<input type="number" step="any" name={name} defaultValue={typeof value === "number" ? value : ""} required={required} /></label>;
  }
  return <label className="admin-field">{field.label}<input name={name} defaultValue={typeof value === "string" ? value : ""} required={required} /></label>;
}

// Select inputs are controlled by local state so that an async parent re-render
// (e.g. receipts arriving) can only change them through the Form key boundary.
function SelectFieldInput({ field, value, name, required }: { field: CatalogField; value: unknown; name: string; required: boolean }) {
  const options = field.options ?? [];
  const [selected, setSelected] = useState(typeof value === "string" ? value : "");
  return <label className="admin-field">{field.label}<select name={name} value={selected} required={required} onChange={(event) => setSelected(event.currentTarget.value)}><option value="">请选择</option>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
}

function toLocalInput(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function CreateForm({ resource, pending, onSubmit, initialOpen }: { resource: CatalogResource; pending: boolean; onSubmit: (form: HTMLFormElement) => Promise<void>; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen === true);
  // Create form renders every non-readOnly field plus createOnly fields even if flagged readOnly.
  const writable = resource.fields.filter((f) => !f.readOnly || f.createOnly);
  if (!open) return <div className="admin-panel-heading"><h2>新建 {resource.label}</h2><button type="button" className="admin-button primary" onClick={() => setOpen(true)}>新建记录</button></div>;
  return <div className="admin-section">
    <div className="admin-panel-heading"><h3>新建 {resource.label}</h3><button type="button" className="admin-button" onClick={() => setOpen(false)} disabled={pending}>收起</button></div>
    <form className="admin-form" onSubmit={(event) => { event.preventDefault(); void onSubmit(event.currentTarget); }}>
      <fieldset className="admin-record-fields" disabled={pending}>
        {writable.map((field) => <FieldInput key={field.key} field={field} value={undefined} />)}
      </fieldset>
      <label className="admin-field">新建原因（必填，至少 3 字）<input name="reason" required minLength={3} maxLength={1000} /></label>
      <div className="admin-actions"><button className="admin-button primary" disabled={pending}>{pending ? "正在提交" : "提交新建"}</button></div>
    </form>
  </div>;
}

interface DetailPanelProps {
  resource: CatalogResource;
  detail: DetailResult;
  pending: boolean;
  canGoBack: boolean;
  navigationLocked: boolean;
  preview: DeletePreview | null;
  onNavigate: (resource: string, id: string) => void;
  onBack: () => void;
  onUpdate: (form: HTMLFormElement) => Promise<void>;
  onState: (action: "archive" | "restore" | "disable" | "enable") => Promise<void>;
  onPreviewDelete: () => Promise<void>;
  onExecuteDelete: () => Promise<void>;
  onResetPreview: () => void;
  /** Optional: the dialog host renders its own authoritative receipts restore UI
   *  and passes none of these. Existing callers (AdminDataManager) still supply
   *  all three and keep the in-panel restore subsection. */
  restoreJobId?: string;
  setRestoreJobId?: (value: string) => void;
  onRestore?: () => Promise<void>;
  onRefresh?: () => void;
  onBusyChange?: (busy: boolean) => void;
  /** When true (dialog host), suppress the in-panel restore UI; the authoritative
   *  receipts selector is rendered once at the dialog level. */
  hideRestore?: boolean;
}

export function DetailPanel(props: DetailPanelProps) {
  const { resource, detail, pending, preview } = props;
  // createOnly fields are read-only in the edit form and shown in the read-only block.
  const writable = resource.fields.filter((f) => !f.readOnly && !f.createOnly);
  const readonly = resource.fields.filter((f) => f.readOnly || f.createOnly);
  return <div>
    <div className="admin-panel-heading"><h2>{resource.label} 详情</h2><span className="admin-badge brand">版本 {detail.state.revision}</span></div>
    {props.canGoBack && <div className="admin-actions" style={{ paddingBottom: 8 }}>
      <button type="button" className="admin-button" disabled={props.navigationLocked} onClick={props.onBack}>← 返回上一记录</button>
    </div>}
    <dl className="admin-kv">
      <dt>记录 ID</dt><dd className="admin-order-id">{detail.id}</dd>
      <dt>状态</dt><dd>{detail.state.archivedAt ? "已归档" : detail.state.disabledAt ? "已禁用" : "正常"}</dd>
      <dt>归档时间</dt><dd>{displayDate(detail.state.archivedAt)}</dd>
      <dt>禁用时间</dt><dd>{displayDate(detail.state.disabledAt)}</dd>
    </dl>
    {detail.domain && <p className="admin-alert">{detail.domain}</p>}

    {readonly.length > 0 && <div className="admin-section"><h3>只读字段</h3><dl className="admin-kv">
      {readonly.map((field) => <div key={field.key} style={{ display: "contents" }}>
        <dt>{field.label}</dt><dd>{displayValue(field, detail.values[field.key])}</dd>
      </div>)}
    </dl></div>}

    <div className="admin-actions" style={{ padding: "10px 0" }}>
      {detail.actions.canArchive && <button type="button" className="admin-button" disabled={pending} onClick={() => void props.onState("archive")}>归档</button>}
      {detail.actions.canRestore && <button type="button" className="admin-button" disabled={pending} onClick={() => void props.onState("restore")}>恢复归档</button>}
      {detail.actions.canDisable && <button type="button" className="admin-button" disabled={pending} onClick={() => void props.onState("disable")}>禁用</button>}
      {detail.actions.canEnable && <button type="button" className="admin-button" disabled={pending} onClick={() => void props.onState("enable")}>启用</button>}
      {detail.actions.canDelete && <button type="button" className="admin-button danger" disabled={pending} onClick={() => void props.onPreviewDelete()}>预览删除</button>}
    </div>

    {preview && <div className="admin-section"><h3>删除预览</h3>
      <p className="admin-muted">到期：{displayDate(preview.expiresAt)} · {preview.blocked && preview.blocked.length > 0 ? "存在受限记录，禁止清理" : preview.scope ? "整单/整会话删除范围如下" : preview.restricted ? "存在引用，禁止删除" : "无引用，可执行删除"}</p>
      {preview.affected.length > 0 ? <ul className="admin-finding-list">{preview.affected.map((a) => <li key={a.model}>{a.model} · 将删除 {a.count} 条</li>)}</ul> : <p className="admin-muted">未发现关联记录</p>}
      {preview.retained && preview.retained.length > 0 && <ul className="admin-finding-list">{preview.retained.map((a) => <li key={a.model}>{a.model} · 保留 {a.count} 条：{a.note}</li>)}</ul>}
      {preview.blocked && preview.blocked.length > 0 && <ul className="admin-finding-list">{preview.blocked.map((a, i) => <li key={`${a.model}-${i}`}>{a.model} · {a.reason}（{a.count} 条）</li>)}</ul>}
      {preview.linkedOrderId && <p className="admin-muted">该会话已绑定订单 {preview.linkedOrderId}，请从订单管理中的整单清理入口删除。</p>}
      <div className="admin-actions" style={{ marginTop: 10 }}>
        <button type="button" className="admin-button danger" disabled={pending || (preview.blocked && preview.blocked.length > 0) || (!preview.scope && preview.restricted) || !!preview.linkedOrderId} onClick={() => void props.onExecuteDelete()}>执行删除</button>
        <button type="button" className="admin-button" disabled={pending} onClick={props.onResetPreview}>取消</button>
      </div>
    </div>}

    {!props.hideRestore && props.setRestoreJobId && props.onRestore && <div className="admin-section"><h3>删除恢复</h3>
      <label className="admin-field">删除维护任务编号<input value={props.restoreJobId ?? ""} onChange={(event) => props.setRestoreJobId?.(event.target.value)} placeholder="执行删除后返回的任务编号" /></label>
      <button type="button" className="admin-button" style={{ marginTop: 10 }} disabled={pending || (props.restoreJobId ?? "").trim().length < 4} onClick={() => void props.onRestore?.()}>从备份恢复</button>
    </div>}

    <ManagedDomainEntry resource={resource.key} recordId={detail.id} values={detail.values} />

    <div className="admin-section">
      <h3>业务操作（领域动作）</h3>
      <AdminManagedOperations
        key={`${detail.id}:${detail.state.revision}`}
        resource={resource.key}
        recordId={detail.id}
        revision={detail.state.revision}
        values={detail.values}
        onChanged={(id, targetResource) => { if (id) void props.onNavigate(targetResource ?? resource.key, id); else props.onRefresh?.(); }}
        onBusyChange={props.onBusyChange}
      />
    </div>

    <div className="admin-section">
      <ManagedRecordRelations
        resource={resource.key}
        recordId={detail.id}
        onNavigate={(key, id) => { if (!props.navigationLocked) props.onNavigate(key, id); }}
      />
    </div>

    <div className="admin-section">
      <ManagedFileViewer resource={resource.key} recordId={detail.id} />
    </div>

    {writable.length > 0 && <div className="admin-section"><h3>字段编辑</h3>
      <form className="admin-form" key={`${detail.id}-${detail.state.revision}`} onSubmit={(event) => { event.preventDefault(); void props.onUpdate(event.currentTarget); }}>
        <fieldset className="admin-record-fields" disabled={pending}>
          {writable.map((field) => <FieldInput key={field.key} field={field} value={detail.values[field.key]} />)}
        </fieldset>
        <label className="admin-field">修改原因（必填，至少 3 字）<input name="reason" required minLength={3} maxLength={1000} /></label>
        <div className="admin-actions"><button className="admin-button primary" disabled={pending}>{pending ? "正在保存" : "保存变更"}</button></div>
      </form>
    </div>}
  </div>;
}

// -----------------------------------------------------------------------------
// Demo console tab
// -----------------------------------------------------------------------------

