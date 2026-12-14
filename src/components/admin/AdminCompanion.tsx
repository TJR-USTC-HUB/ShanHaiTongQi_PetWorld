"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { adminRequest, displayDate } from "./client";
import { AdminRecordDialog } from "./AdminRecordDialog";
import type { CatalogResource } from "./AdminDataManager";
import "./admin-workspace.css";
import "./admin-domain-lists.css";

// -----------------------------------------------------------------------------
// Companion (口袋 / 纪念) workspace. Real domain page over /api/admin/data — no
// mock state, no raw SQL, no direct keepsake toggle (owner-only, enforced by the
// server domain; presented read-only here).
// -----------------------------------------------------------------------------

interface TabConfig {
  key: string;
  label: string;
  resource: string;
  /** Optional extra filter passed to the generic list API. */
  filterMode?: "KEEPSAKE";
  showUpload: boolean;
  note?: string;
}

const TABS: TabConfig[] = [
  { key: "pocket-twins", label: "口袋分身", resource: "pocket-twins", showUpload: false, note: "口袋分身由主人端开启；纪念模式（KEEPSAKE）需主人本人二次确认，后台仅只读展示。" },
  { key: "postcards", label: "明信片", resource: "postcards", showUpload: true },
  { key: "moments", label: "名场面", resource: "moments", showUpload: true },
  { key: "voices", label: "原声", resource: "voices", showUpload: true },
  { key: "pocket-assets", label: "素材", resource: "pocket-assets", showUpload: true },
  { key: "keepsake", label: "星海时光馆", resource: "pocket-twins", filterMode: "KEEPSAKE", showUpload: false, note: "星海时光馆即纪念模式（KEEPSAKE）：原始资料留存，纪念开启需主人本人确认，后台不可直接切换。" },
];

const PAGE_SIZES = [10, 20, 50, 100] as const;

// Preferred display columns per resource; unknown keys fall back to "待补充".
const DISPLAY_COLUMNS: Record<string, Array<{ key: string; label: string }>> = {
  "pocket-twins": [
    { key: "petId", label: "宠物" },
    { key: "mode", label: "模式" },
    { key: "remindersMuted", label: "提醒静音" },
    { key: "updatedAt", label: "更新时间" },
  ],
  postcards: [
    { key: "title", label: "标题" },
    { key: "twinId", label: "口袋分身" },
    { key: "status", label: "状态" },
    { key: "createdAt", label: "创建时间" },
  ],
  moments: [
    { key: "title", label: "标题" },
    { key: "twinId", label: "口袋分身" },
    { key: "code", label: "编码" },
    { key: "isAccepted", label: "已采纳" },
  ],
  voices: [
    { key: "label", label: "标签" },
    { key: "twinId", label: "口袋分身" },
    { key: "moodTag", label: "情绪" },
    { key: "isAccepted", label: "已采纳" },
  ],
  "pocket-assets": [
    { key: "label", label: "标签" },
    { key: "kind", label: "类型" },
    { key: "twinId", label: "口袋分身" },
    { key: "createdAt", label: "创建时间" },
  ],
};

interface ListRow { id: string; values: Record<string, unknown>; state: { archivedAt: string | null; disabledAt: string | null; revision: number } }
interface ListResult { resource: string; items: ListRow[]; total: number; page: number; pageSize: number; sortKey: string; sortDir: "asc" | "desc" }

type DialogMode = null | { kind: "create" } | { kind: "detail"; recordId: string };

function errMsg(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

function displayValue(raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "待补充";
  if (typeof raw === "boolean") return raw ? "是" : "否";
  if (typeof raw === "number") return String(raw);
  if (typeof raw === "string") {
    // Heuristic: ISO date-ish strings render via displayDate.
    if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) return displayDate(raw);
    return raw;
  }
  if (Array.isArray(raw)) return `数组（${raw.length} 项）`;
  if (typeof raw === "object") return `对象（${Object.keys(raw as Record<string, unknown>).length} 字段）`;
  return "待补充";
}

function rowStatus(row: ListRow): string {
  if (row.state.archivedAt) return "已归档";
  if (row.state.disabledAt) return "已禁用";
  return "正常";
}

export function AdminCompanion() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTab = useMemo(() => {
    const raw = searchParams.get("tab");
    return TABS.find((t) => t.key === raw) ?? TABS[0];
  }, [searchParams]);
  const [tabKey, setTabKey] = useState<string>(initialTab.key);
  const tab = useMemo(() => TABS.find((t) => t.key === tabKey) ?? TABS[0], [tabKey]);

  // Reflect the active tab in the URL so nav highlight / back-refresh land on
  // the correct tab. Preserve every other query param; only `tab` is replaced.
  const syncTabParam = useCallback((key: string) => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", key);
    const next = params.toString();
    const href = next ? `${pathname}?${next}` : pathname;
    const current = `${window.location.pathname}${window.location.search}`;
    if (href !== current) router.replace(href, { scroll: false });
  }, [pathname, router, searchParams]);

  const selectTab = useCallback((key: string) => {
    setTabKey(key);
    syncTabParam(key);
  }, [syncTabParam]);

  const [catalog, setCatalog] = useState<CatalogResource[] | null>(null);
  const [catalogError, setCatalogError] = useState("");

  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);

  const [list, setList] = useState<ListResult | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Only one dialog may be open; it holds the resource key so a stale dialog
  // never resurrects after a tab switch.
  const [dialog, setDialog] = useState<DialogMode>(null);
  const [dialogResource, setDialogResource] = useState<string>(tab.resource);

  const listController = useRef<AbortController | null>(null);

  // Load catalog once.
  useEffect(() => {
    let cancelled = false;
    adminRequest<{ resources: CatalogResource[] }>("/api/admin/data")
      .then((data) => { if (!cancelled) setCatalog(data.resources); })
      .catch((reason: unknown) => { if (!cancelled) setCatalogError(errMsg(reason, "加载数据目录失败")); });
    return () => { cancelled = true; };
  }, []);

  const resourceMeta = useMemo(() => catalog?.find((r) => r.key === tab.resource) ?? null, [catalog, tab.resource]);

  // Reset list state when tab changes; the searchParams-driven tab keeps the
  // outer URL in sync so a refresh reopens the same tab.
  useEffect(() => {
    setTabKey(initialTab.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab.key]);

  useEffect(() => {
    setSearch(""); setAppliedSearch(""); setPage(1); setList(null); setListError("");
  }, [tab.key]);

  const loadList = useCallback((signal: AbortSignal) => {
    setListLoading(true); setListError("");
    const params = new URLSearchParams();
    if (appliedSearch) params.set("search", appliedSearch);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    // real generic API accepts a `filters` JSON string; we use a single-field
    // equality filter that the data-manager applies on top of its own allow-list.
    if (tab.filterMode) params.set("filters", JSON.stringify({ mode: tab.filterMode }));
    adminRequest<ListResult>(`/api/admin/data/${encodeURIComponent(tab.resource)}?${params.toString()}`, { signal })
      .then((data) => { if (!signal.aborted) setList(data); })
      .catch((reason: unknown) => { if (!signal.aborted) setListError(errMsg(reason, "加载列表失败")); })
      .finally(() => { if (!signal.aborted) setListLoading(false); });
  }, [tab.resource, tab.filterMode, appliedSearch, page, pageSize]);

  useEffect(() => {
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    loadList(controller.signal);
    return () => controller.abort();
  }, [loadList, refreshNonce]);

  function refreshAll() { setRefreshNonce((n) => n + 1); }

  function openCreate() {
    setDialogResource(tab.resource);
    setDialog({ kind: "create" });
  }

  function openDetail(id: string) {
    setDialogResource(tab.resource);
    setDialog({ kind: "detail", recordId: id });
  }

  function closeDialog() {
    setDialog(null);
  }

  const totalPages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const columns = DISPLAY_COLUMNS[tab.resource] ?? DISPLAY_COLUMNS.postcards;

  // The dialog must render ONLY when its bootstrapped resource matches the
  // active tab, otherwise a stale request could cross-wire resources.
  const dialogOpen = dialog !== null;
  // KEEPSAKE opens only via owner confirmation; never expose an admin-create
  // entry on the 星海时光馆 tab (which reads the same pocket-twins resource).
  const createAllowed = tab.key !== "keepsake" && (Boolean(resourceMeta?.canCreate) || ["media", "pocket-assets", "voices", "provider-documents", "evidences"].includes(tab.resource));

  return <>
    <div className="admin-page-heading">
      <div>
        <p className="admin-eyebrow">超级管理员 · 口袋与纪念</p>
        <h1>陪伴与纪念工作台</h1>
        <p className="admin-muted">真实口袋分身、明信片、名场面、原声与素材管理。原始资料留存，纪念开启需主人本人确认。</p>
      </div>
      <span className="admin-badge brand">SUPER · 陪伴</span>
    </div>

    <div className="admin-tabs" role="tablist">
      {TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={tab.key === t.key}
          className={`admin-tab${tab.key === t.key ? " active" : ""}`}
          onClick={() => selectTab(t.key)}
        >{t.label}</button>
      ))}
    </div>

    <div className="admin-panel">
      {catalogError && <p className="admin-alert error" role="alert">{catalogError}</p>}
      {tab.note && <p className="admin-alert">{tab.note}</p>}
      {tab.filterMode === "KEEPSAKE" && <p className="admin-alert">星海时光馆：只读展示纪念模式口袋分身。原始资料留存，纪念开启需主人确认。</p>}

      <div className="admin-toolbar">
        <label className="admin-field" style={{ flex: "1 1 200px" }}>搜索
          <input
            value={search}
            placeholder="输入标题、宠物、分身等关键词"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { setPage(1); setAppliedSearch(search.trim()); } }}
          />
        </label>
        <button type="button" className="admin-button" disabled={listLoading} onClick={() => { setPage(1); setAppliedSearch(search.trim()); }}>搜索</button>
        <button type="button" className="admin-button" disabled={listLoading} onClick={() => { setSearch(""); setAppliedSearch(""); setPage(1); }}>清空</button>
        {createAllowed && (
          <button type="button" className="admin-button primary" onClick={openCreate}>
            {["voices", "pocket-assets", "media"].includes(tab.resource) ? "上传" : "新增"}
            {tab.label}
          </button>
        )}
      </div>

      <div className="admin-panel-heading">
        <h2>{tab.label}</h2>
        <span className="admin-muted">共 {list?.total ?? 0} 条 · 第 {list?.page ?? page}/{totalPages} 页</span>
      </div>

      {listError && <p className="admin-alert error" role="alert">{listError}</p>}
      {listLoading && (!list || list.items.length === 0) && <p className="admin-empty" role="status">正在加载…</p>}

      {!listLoading && !listError && list && list.items.length === 0 && <p className="admin-empty">暂无记录</p>}

      {list && list.items.length > 0 && (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr>
              {columns.map((col) => <th key={col.key}>{col.label}</th>)}
              <th>状态</th><th>操作</th>
            </tr></thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.id}>
                  {columns.map((col) => <td key={col.key}>{displayValue(row.values[col.key])}</td>)}
                  <td><span className={`admin-badge${row.state.archivedAt || row.state.disabledAt ? " attention" : ""}`}>{rowStatus(row)}</span></td>
                  <td>
                    <div className="admin-row-actions">
                      <button type="button" className="admin-button" onClick={() => openDetail(row.id)}>打开</button>
                      {tab.filterMode !== "KEEPSAKE" && <>
                        <button type="button" className="admin-button ghost" onClick={() => openDetail(row.id)}>维护</button>
                        <button type="button" className="admin-button danger" onClick={() => openDetail(row.id)}>删除</button>
                      </>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="admin-pager">
        <span>共 {list?.total ?? 0} 条</span>
        <span className="admin-pager-number">
          <label className="admin-page-size">每页
            <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}>
              {PAGE_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <button type="button" className="admin-button" disabled={listLoading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</button>
          <button type="button" className="admin-button" disabled={listLoading || page >= totalPages} onClick={() => setPage((p) => p + 1)}>下一页</button>
        </span>
      </div>
    </div>

    {dialogOpen && (
      <AdminRecordDialog
        key={`${dialogResource}:${dialog && "recordId" in dialog ? dialog.recordId : "create"}`}
        resource={dialogResource}
        recordId={dialog && "recordId" in dialog ? dialog.recordId : undefined}
        create={dialog?.kind === "create"}
        onClose={closeDialog}
        onChanged={refreshAll}
      />
    )}
  </>;
}
