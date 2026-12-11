"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, displayDate } from "./client";
import {
  CreateForm,
  DetailPanel,
  collectPayload,
  errorMessage,
  type CatalogResource,
  type DeletePreview,
  type DetailResult,
} from "./AdminDataManager";
import { AdminManagedOperations } from "./AdminManagedOperations";
import AdminPermanentDelete from "./AdminPermanentDelete";
import "./admin-workspace.css";

interface AdminRecordDialogProps {
  resource: string;
  recordId?: string;
  create?: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

interface FocusEntry { resource: string; id: string }
interface ReceiptItem { jobId: string; recordId: string; createdAt: string; purgePending?: boolean }

/**
 * Shared real-record drawer. All mutations hit the SAME /api/admin/data
 * endpoints AdminDataManager uses; there is no local/mock state authority.
 * Navigation between related records pushes onto an internal back-stack and
 * stays inside this dialog (never touches the outer URL or renders a shell).
 */
export function AdminRecordDialog({ resource, recordId, create, onClose, onChanged }: AdminRecordDialogProps) {
  const [catalog, setCatalog] = useState<CatalogResource[] | null>(null);
  const [catalogError, setCatalogError] = useState("");

  const [current, setCurrent] = useState<FocusEntry | null>(recordId ? { resource, id: recordId } : null);
  // Last known receipt (jobId + recordId) for the focused resource. Tracked at
  // the dialog level so restore never depends on a possibly-stale detail read.
  const [receiptAnchors, setReceiptAnchors] = useState<Record<string, ReceiptItem[]>>({});
  const [stack, setStack] = useState<FocusEntry[]>([]);
  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [operationReason, setOperationReason] = useState("");
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [pending, setPending] = useState(false);
  // Child-domain (AdminManagedOperations) write-in-flight signal. Combined with
  // `pending` so Escape / backdrop / close never fire mid-write.
  const [childBusy, setChildBusy] = useState(false);

  const [restoreJobId, setRestoreJobId] = useState("");
  const [restoreTargetId, setRestoreTargetId] = useState("");

  const attempts = useRef(new Map<string, string>());
  const detailController = useRef<AbortController | null>(null);
  const receiptsController = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  function attemptKey(operation: string, payload: unknown): string {
    const signature = JSON.stringify([operation, payload]);
    let key = attempts.current.get(signature);
    if (!key) { key = crypto.randomUUID(); attempts.current.set(signature, key); }
    return key;
  }

  // Load the real data catalog once; the dialog needs metadata for whatever
  // resource it renders (including after relationship navigation).
  useEffect(() => {
    let cancelled = false;
    adminRequest<{ resources: CatalogResource[] }>("/api/admin/data")
      .then((data) => { if (!cancelled) setCatalog(data.resources); })
      .catch((reason: unknown) => { if (!cancelled) setCatalogError(errorMessage(reason, "加载数据目录失败")); });
    return () => { cancelled = true; };
  }, []);

  const openRecord = useCallback(async (resKey: string, id: string) => {
    detailController.current?.abort();
    const controller = new AbortController();
    detailController.current = controller;
    setDetailLoading(true); setDetailError(""); setDetail(null); setPreview(null);
    try {
      const data = await adminRequest<DetailResult>(`/api/admin/data/${encodeURIComponent(resKey)}/${encodeURIComponent(id)}`, { signal: controller.signal });
      if (!controller.signal.aborted) setDetail(data);
    } catch (reason) {
      if (!controller.signal.aborted) setDetailError(errorMessage(reason, "加载详情失败"));
    } finally {
      if (!controller.signal.aborted) setDetailLoading(false);
    }
  }, []);

  const reloadDetail = useCallback((id: string) => {
    if (current) void openRecord(current.resource, id);
  }, [current, openRecord]);

  // Load detail whenever the focused record changes. Also abort any in-flight
  // read when the focus is cleared (delete / create handoff).
  useEffect(() => {
    if (!current) { detailController.current?.abort(); return; }
    void openRecord(current.resource, current.id);
    return () => { detailController.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.resource, current?.id]);

  // Load real server-side maintenance receipts filtered to the current resource
  // so restore remains available even after the record is deleted.
  const loadReceipts = useCallback((resKey: string) => {
    receiptsController.current?.abort();
    if (!resKey) { setReceiptAnchors((prev) => ({ ...prev, [resKey]: [] })); setRestoreJobId(""); setRestoreTargetId(""); return; }
    const controller = new AbortController();
    receiptsController.current = controller;
    adminRequest<{ receipts: Array<{ kind: string; jobId: string; recordId: string; createdAt: string; purgePending?: boolean }> }>(`/api/admin/maintenance-receipts?resource=${encodeURIComponent(resKey)}`, { signal: controller.signal })
      .then(({ receipts: items }) => {
        if (controller.signal.aborted) return;
        const deleteReceipts = items.filter((item) => item.kind === "DELETE");
        setReceiptAnchors((prev) => ({ ...prev, [resKey]: deleteReceipts }));
        // Only pre-fill the global restore selectors if they are currently empty
        // and the user has not chosen a different receipt.
        setRestoreJobId((prev) => prev || deleteReceipts[0]?.jobId || "");
        setRestoreTargetId((prev) => prev || deleteReceipts[0]?.recordId || "");
      })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setActionError(errorMessage(reason, "加载恢复任务失败")); });
  }, []);

  // Track the CURRENT focus resource (not just the original prop) so that after
  // relationship navigation the restore picker never shows receipts from the
  // previous scope.
  const activeResourceKey = current?.resource ?? resource;

  // Reset stale restore selectors + preview/detail and reload receipts whenever
  // the active resource actually changes. Load is guarded so aborted/outdated
  // scopes can never populate the pair.
  useEffect(() => {
    setRestoreJobId("");
    setRestoreTargetId("");
    setPreview(null);
    loadReceipts(activeResourceKey);
    return () => { receiptsController.current?.abort(); };
  }, [activeResourceKey, loadReceipts]);

  // Backdrop scroll lock + focus restore. Escape is bound separately so it can
  // respect the pending flag without rebinding the whole effect each keystroke.
  useEffect(() => {
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
      restoreFocusRef.current?.focus?.();
    };
  }, []);

  function isBusy(): boolean { return pending || childBusy; }

  function trapFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      if (isBusy()) return;
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !panelRef.current) return;
    const focusables = panelRef.current.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    // Exclude disabled, aria-hidden, hidden, and zero-size (display:none) nodes
    // so the trap never lands on elements that the browser will not focus.
    const enabled = Array.from(focusables).filter((el) => {
      if (el.hasAttribute("disabled")) return false;
      if (el.getAttribute("aria-hidden") === "true") return false;
      if (el.hasAttribute("hidden")) return false;
      if (el.tabIndex === -1) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (enabled.length === 0) return;
    const first = enabled[0];
    const last = enabled[enabled.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  function navigateToRecord(targetResource: string, targetId: string) {
    if (isBusy()) { setActionError("请等待当前操作完成后再切换记录"); return; }
    if (!catalog?.some((item) => item.key === targetResource)) { setActionError("该类记录的管理入口暂不可用"); return; }
    if (current) setStack((prev) => [...prev, current]);
    setNotice(""); setActionError("");
    setCurrent({ resource: targetResource, id: targetId });
  }

  function goBack() {
    if (stack.length === 0 || isBusy()) return;
    const prev = stack[stack.length - 1];
    setStack((slice) => slice.slice(0, -1));
    setNotice(""); setActionError("");
    setCurrent(prev);
  }

  function afterAction(message: string, id?: string) {
    attempts.current.clear();
    setNotice(message); setActionError("");
    onChanged?.();
    if (id) reloadDetail(id);
  }

  // FIX: `current` may be null on initial create. resolve against catalog, then
  // fall back to the `resource` prop so the create form is always reachable.
  const currentKey = current?.resource ?? resource;
  const activeResource = current && detail && detail.id === current.id && detail.metadata && detail.metadata.key === currentKey
    ? detail.metadata
    : (catalog?.find((item) => item.key === currentKey) ?? detail?.metadata ?? null);

  // State actions match the real API enum exactly: lowercase. The reason
  // string is reused; `restore` here maps to ARCHIVE-reversal (state), NOT the
  // backup restore below, which uses RESTORE_DELETE.
  type StateInput = "archive" | "restore" | "disable" | "enable";

  async function submitCreate(form: HTMLFormElement) {
    if (!activeResource || !activeResource.canCreate) return;
    const reason = String(new FormData(form).get("reason") || "").trim();
    if (reason.length < 3) { setActionError("请填写至少 3 个字的新建说明"); return; }
    setPending(true); setActionError(""); setNotice("");
    const payload = collectPayload(activeResource, form, true);
    if (payload.error) { setActionError(payload.error); setPending(false); return; }
    try {
      const result = await adminRequest<{ id: string }>(`/api/admin/data/${encodeURIComponent(activeResource.key)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: payload.data, reason, idempotencyKey: attemptKey("create", { resource: activeResource.key, data: payload.data, reason }) }),
      });
      setNotice(`已新建 ${activeResource.label} 记录`);
      setActionError("");
      attempts.current.clear();
      onChanged?.();
      form.reset();
      if (result.id) { setStack([]); setCurrent({ resource: activeResource.key, id: result.id }); }
    } catch (reason2) {
      setActionError(errorMessage(reason2, "新建失败"));
    } finally {
      setPending(false);
    }
  }

  async function submitUpdate(form: HTMLFormElement) {
    if (!activeResource || !detail) return;
    const reason = String(new FormData(form).get("reason") || "").trim();
    if (reason.length < 3) { setActionError("请填写至少 3 个字的修改原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    const payload = collectPayload(activeResource, form, false);
    if (payload.error) { setActionError(payload.error); setPending(false); return; }
    if (Object.keys(payload.data).length === 0) { setActionError("没有需要提交的字段变更"); setPending(false); return; }
    try {
      await adminRequest(`/api/admin/data/${encodeURIComponent(activeResource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: payload.data, reason, idempotencyKey: attemptKey("update", { resource: activeResource.key, id: detail.id, data: payload.data, reason, revision: detail.state.revision }), expectedRevision: detail.state.revision }),
      });
      afterAction("记录已保存并留痕", detail.id);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "保存失败"));
    } finally {
      setPending(false);
    }
  }

  async function stateAction(action: StateInput) {
    if (!activeResource || !detail) return;
    const labelMap: Record<StateInput, string> = { archive: "归档", restore: "恢复归档", disable: "禁用", enable: "启用" };
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      await adminRequest(`/api/admin/data/${encodeURIComponent(activeResource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, reason: reason.trim(), idempotencyKey: attemptKey(action, { resource: activeResource.key, id: detail.id, reason, revision: detail.state.revision }), expectedRevision: detail.state.revision }),
      });
      afterAction(`${activeResource.label} 已${labelMap[action]}`, detail.id);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "操作失败"));
    } finally {
      setPending(false);
    }
  }

  async function previewDeleteAction() {
    if (!activeResource || !detail) return;
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的删除说明"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      const data = await adminRequest<DeletePreview>(`/api/admin/data/${encodeURIComponent(activeResource.key)}/${encodeURIComponent(detail.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "PREVIEW_DELETE", reason: reason.trim(), idempotencyKey: attemptKey("preview", { resource: activeResource.key, id: detail.id, reason }) }),
      });
      setPreview(data);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "生成删除预览失败"));
    } finally {
      setPending(false);
    }
  }

  async function executeDeleteAction() {
    if (!activeResource || !detail || !preview) return;
    if (preview.blocked && preview.blocked.length > 0) { setActionError("存在受限记录，禁止清理"); return; }
    if (preview.restricted && (!preview.blocked || preview.blocked.length === 0) && (!preview.scope || !["orders", "conversations", "users"].includes(preview.scope))) {
      setActionError("存在引用记录，禁止删除"); return;
    }
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的删除原因"); return; }
    // Capture the resource/id this delete targets so a stale current-resource
    // switch (or late receipt fetch) can never mis-restore the wrong record.
    const deletedResource = activeResource.key;
    const deletedId = detail.id;
    setPending(true); setActionError(""); setNotice("");
    try {
      const receipt = await adminRequest<{ jobId: string }>(`/api/admin/data/${encodeURIComponent(deletedResource)}/${encodeURIComponent(deletedId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "EXECUTE_DELETE", previewId: preview.previewId, expectedRevision: detail.state.revision, reason: reason.trim(), idempotencyKey: attemptKey("delete", { resource: deletedResource, id: deletedId, previewId: preview.previewId, reason }) }),
      });
      setPreview(null);
      setDetail(null);
      setCurrent(null);
      attempts.current.clear();
      // Remember the exact (resource, jobId, recordId) pair BEFORE refreshing
      // receipts, so a late fetch on a different resource cannot overwrite it.
      setReceiptAnchors((prev) => ({
        ...prev,
        [deletedResource]: [{ jobId: receipt.jobId, recordId: deletedId, createdAt: new Date().toISOString() }, ...(prev[deletedResource] ?? [])],
      }));
      setRestoreJobId(receipt.jobId);
      setRestoreTargetId(deletedId);
      setNotice(`${activeResource.label} 已删除，已在下方恢复区生成彻底删除入口`);
      setActionError("");
      onChanged?.();
      loadReceipts(deletedResource);
    } catch (reason2) {
      setActionError(errorMessage(reason2, "删除失败"));
    } finally {
      setPending(false);
    }
  }

  async function restoreDeleteAction() {
    const resKey = activeResourceKey;
    if (!resKey || !restoreJobId.trim()) { setActionError("请填写删除任务编号后再恢复"); return; }
    const planRestoreTargetId = restoreTargetId;
    if (!planRestoreTargetId) { setActionError("请填写待恢复的原记录编号"); return; }
    const reason = operationReason;
    if (reason.trim().length < 3) { setActionError("请填写至少 3 个字的恢复原因"); return; }
    setPending(true); setActionError(""); setNotice("");
    try {
      await adminRequest(`/api/admin/data/${encodeURIComponent(resKey)}/${encodeURIComponent(planRestoreTargetId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "RESTORE_DELETE", jobId: restoreJobId.trim(), reason: reason.trim(), idempotencyKey: attemptKey("restore-delete", { resource: resKey, id: planRestoreTargetId, jobId: restoreJobId.trim(), reason }) }),
      });
      attempts.current.clear();
      setNotice("记录已从删除备份恢复");
      setActionError("");
      setReceiptAnchors((prev) => ({ ...prev, [resKey]: (prev[resKey] ?? []).filter((item) => item.jobId !== restoreJobId.trim()) }));
      setRestoreJobId(""); setRestoreTargetId("");
      onChanged?.();
      loadReceipts(resKey);
      setStack([]);
      setCurrent({ resource: resKey, id: planRestoreTargetId });
    } catch (reason2) {
      setActionError(errorMessage(reason2, "恢复失败"));
    } finally {
      setPending(false);
    }
  }

  const creating = create === true && !current;
  const title = creating
    ? (activeResource ? `新建 ${activeResource.label}` : "新建记录")
    : (activeResource ? `${activeResource.label} 详情` : "记录详情");

  // Global restore receipts scoped to the authoritative resource. Prefer the
  // receipt we just tracked pre-fetch over server receipts so a deleteside
  // jobId/recordId pair is never lost to a stale late POST.
  const globalReceipts = receiptAnchors[activeResourceKey] ?? [];

  return (
    <div className="admin-record-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !isBusy()) onClose(); }}>
      <div
        className="admin-record-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-record-dialog-title"
        tabIndex={-1}
        ref={panelRef}
        onKeyDown={trapFocus}
      >
        <header className="admin-record-dialog-header">
          <div className="admin-record-dialog-heading">
            <h2 id="admin-record-dialog-title">{title}</h2>
            {activeResource && <span className="admin-badge brand">{activeResource.group}</span>}
          </div>
          <div className="admin-actions">
            {stack.length > 0 && <button type="button" className="admin-button" disabled={isBusy() || detailLoading} onClick={goBack}>← 返回上一记录</button>}
            <button type="button" className="admin-button" disabled={isBusy()} onClick={onClose}>关闭</button>
          </div>
        </header>

        <div className="admin-record-dialog-body">
          {notice && <p className="admin-alert" role="status">{notice}</p>}
          {actionError && <p className="admin-alert error" role="alert">{actionError}</p>}
          {catalogError && <p className="admin-alert error" role="alert">{catalogError}</p>}

          <label className="admin-field">维护操作原因（归档、启停、删除、恢复共用）
            <input value={operationReason} onChange={(event) => setOperationReason(event.target.value)} minLength={3} maxLength={1000} placeholder="说明操作原因，至少 3 字" disabled={isBusy()} />
          </label>

          {globalReceipts.length > 0 && (
            <section className="admin-section">
              <h3>从服务端备份恢复</h3>
              <p className="admin-muted">可恢复任务由服务器保存，切换浏览器后仍可查找。</p>
              <label className="admin-field">选择删除记录
                <select value={restoreJobId} onChange={(event) => { const item = globalReceipts.find((entry) => entry.jobId === event.target.value); setRestoreJobId(item?.jobId ?? ""); setRestoreTargetId(item?.recordId ?? ""); }} disabled={isBusy()}>
                  {globalReceipts.map((item) => <option key={item.jobId} value={item.jobId}>{displayDate(item.createdAt)} · {item.recordId}</option>)}
                </select>
              </label>
              <button type="button" className="admin-button" style={{ marginTop: 10 }} disabled={isBusy() || !restoreTargetId || globalReceipts.some((item) => item.jobId === restoreJobId && item.purgePending === true)} onClick={() => void restoreDeleteAction()}>从备份恢复</button>
            </section>
          )}

          {globalReceipts.length > 0 && (
            <AdminPermanentDelete
              key={restoreJobId}
              resource={activeResourceKey}
              recordId={restoreTargetId}
              jobId={restoreJobId}
              reason={operationReason}
              onBusyChange={setChildBusy}
              onPurged={() => {
                const purgedJobId = restoreJobId;
                const purgedResource = activeResourceKey;
                setReceiptAnchors((prev) => ({ ...prev, [purgedResource]: (prev[purgedResource] ?? []).filter((item) => item.jobId !== purgedJobId) }));
                setRestoreJobId(""); setRestoreTargetId("");
                setNotice("记录已彻底删除，不可恢复");
                setActionError("");
                loadReceipts(purgedResource);
                onChanged?.();
              }}
            />
          )}

          {creating && !activeResource && <p className="admin-empty">正在加载资源元数据…</p>}

          {creating && activeResource && activeResource.canCreate && (
            <CreateForm resource={activeResource} pending={isBusy()} onSubmit={submitCreate} initialOpen />
          )}

          {creating && activeResource && !activeResource.canCreate && (
            <section className="admin-section">
              <h3>该资源不支持直接新建表单</h3>
              <p className="admin-muted">此资源没有可自助新建的普通记录，需通过对应的领域流程创建（例如真实文件上传）。</p>
              <AdminManagedOperations
                key={`create:${activeResource.key}`}
                resource={activeResource.key}
                recordId=""
                revision={0}
                values={{}}
                onChanged={(newId, targetResource) => {
                  onChanged?.();
                  if (newId) {
                    const resKey = targetResource ?? activeResource.key;
                    setStack([]);
                    setCurrent({ resource: resKey, id: newId });
                    loadReceipts(resKey);
                  }
                }}
                onBusyChange={setChildBusy}
              />
            </section>
          )}

          {!creating && detailLoading && <p className="admin-empty" role="status">正在加载记录详情…</p>}
          {!creating && detailError && <p className="admin-alert error" role="alert">{detailError}</p>}
          {!creating && !detailLoading && !detail && !detailError && !current && <p className="admin-empty">选择列表中记录的“详情”以查看与维护</p>}
          {!creating && !detailLoading && !detail && current && !detailError && <p className="admin-empty">记录已删除，可使用上方恢复区从备份恢复。</p>}

          {!creating && detail && activeResource && (
            <DetailPanel
              resource={activeResource}
              detail={detail}
              pending={isBusy()}
              canGoBack={stack.length > 0}
              navigationLocked={isBusy() || detailLoading}
              preview={preview}
              onNavigate={navigateToRecord}
              onBack={goBack}
              onUpdate={submitUpdate}
              onState={stateAction}
              onPreviewDelete={previewDeleteAction}
              onExecuteDelete={executeDeleteAction}
              onRefresh={() => { onChanged?.(); if (detail) reloadDetail(detail.id); }}
              onResetPreview={() => setPreview(null)}
              onBusyChange={setChildBusy}
              hideRestore
            />
          )}

          {/* Generic uploads/create for resources without a selected record, so
              media / assets / voices / provider-documents / evidences can still
              create a real record immediately (server returns the new id). */}
          {!creating && !current && activeResource && (
            <AdminManagedOperations
              key={`new:${activeResource.key}`}
              resource={activeResource.key}
              recordId=""
              revision={0}
              values={{}}
              onChanged={(newId, targetResource) => {
                onChanged?.();
                if (newId) {
                  const resKey = targetResource ?? activeResource.key;
                  setStack([]);
                  setCurrent({ resource: resKey, id: newId });
                  loadReceipts(resKey);
                }
              }}
              onBusyChange={setChildBusy}
            />
          )}
        </div>
      </div>
    </div>
  );
}
