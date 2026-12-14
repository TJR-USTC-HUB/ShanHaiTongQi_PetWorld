"use client";

import { AdminListControls, AdminSortHeader, useAdminListBack, listConfig, useAdminList, createdDateFields } from "./AdminListControls";
import { AdminPager } from "./AdminPager";
import { AdminRecordDialog } from "./AdminRecordDialog";
import { AdminBatchToolbar, AdminSelectCell, AdminSelectHeader, type BatchResultSummary } from "./AdminBatchToolbar";
import { useAdminSelection } from "./useAdminSelection";
import { batchRecoverableDelete, batchRejectReviews } from "./adminBatchActions";

import Link from "next/link";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";
import "./admin-domain-lists.css";

type ReviewStatus = "PENDING" | "NEEDS_MORE_INFO" | "APPROVED" | "REJECTED";
type Application = { id: string; applicantName?: string; districts?: string[]; species?: string[]; serviceTypes?: string[]; priceText?: string; bio?: string; status: ReviewStatus; version: number; createdAt: string; updatedAt?: string; reviewReason?: string | null; serviceRadiusM?: number | null; district?: string | null; tierPricing?: unknown; missingRequirements?: string[]; isListed?: boolean; suspendedAt?: string | null; healthReportIssuedAt?: string | null; healthReportExpiresAt?: string | null };
type Document = { id: string; type: string; status: string; mimeType: string; originalName: string; issuedAt?: string | null; expiresAt?: string | null; previewUrl?: string | null };
type ReviewLog = { id: string; action: string; reason?: string | null; applicationVersion?: number; createdAt: string; admin?: { displayName?: string } | null };
const statusLabels: Record<ReviewStatus, string> = { PENDING: "待审核", NEEDS_MORE_INFO: "待补充", APPROVED: "已通过", REJECTED: "未通过" };
const documentStatusLabels: Record<string, string> = { SUBMITTED: "已提交", ACCEPTED: "已接受", REJECTED: "未通过", EXPIRED: "已过期" };
const reviewActionLabels: Record<string, string> = { APPROVE: "通过", REQUEST_MORE: "退回补充", REJECT: "不通过" };
const serviceLabels: Record<string, string> = { CAT_HOME_VISIT: "宠物上门照护", PET_HOME_VISIT: "宠物上门照护", PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗", home_feeding: "上门喂养" };
const checklist: { key: keyof Checklist; label: string }[] = [
  { key: "profile", label: "资料完整，头像和昵称无不当内容" },
  { key: "location", label: "出发点与服务半径合理" },
  { key: "pricing", label: "阶梯报价合理且没有倒挂" },
  { key: "health", label: "体检报告清晰且在有效期内" },
  { key: "experience", label: "经验与服务范围相符" },
  { key: "history", label: "停用历史已核对" },
];
type Checklist = { profile: boolean; location: boolean; pricing: boolean; health: boolean; experience: boolean; history: boolean };
const blankChecklist: Checklist = { profile: false, location: false, pricing: false, health: false, experience: false, history: false };
function statusBadge(status: ReviewStatus) { return <span className={`admin-badge ${status === "APPROVED" ? "trust" : status === "REJECTED" ? "danger" : "brand"}`}>{statusLabels[status] ?? status}</span>; }
function tiers(value: unknown): Array<{ maxDistanceM: number; priceCents: number }> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is { maxDistanceM: number; priceCents: number } =>
    typeof item === "object" && item !== null && typeof item.maxDistanceM === "number" && typeof item.priceCents === "number");
}

const config = listConfig({
  path: "/api/admin/reviews", key: "items", sorts: ["createdAt", "status", "updatedAt"],
  fields: [
    { name: "q", label: "搜索申请", placeholder: "昵称或申请号" },
    { name: "status", label: "审核状态", options: statusLabels, requiredOption: true },
    { name: "district", label: "服务区县", placeholder: "输入区县", secondary: true },
    ...createdDateFields,
  ],
  defaults: { status: "PENDING" },
});

export function ReviewsList({ canManage = false, canDecide = false }: { canManage?: boolean; canDecide?: boolean }) {
  const list = useAdminList<Application>(config);
  const router = useRouter();
  const { items, total, loading, page, setPage, error } = list;
  const [dialog, setDialog] = useState<{ recordId?: string; create?: boolean } | null>(null);
  const pageIds = useMemo(() => items.map((item) => item.id), [items]);
  const selectionResetKey = `${list.page}|${list.pageSize}|${list.sortBy ?? ""}|${list.sortDir}|${JSON.stringify(list.filters)}`;
  const selection = useAdminSelection(pageIds, selectionResetKey);
  const [batchReason, setBatchReason] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [batchSummary, setBatchSummary] = useState<BatchResultSummary | null>(null);
  const showSelect = canDecide || canManage;

  function openDetail(id: string) {
    router.push(list.detailHref(`/admin/reviews/${encodeURIComponent(id)}`));
  }

  async function runBatchReject() {
    if (!canDecide || batchBusy || selection.selectedIds.length === 0) return;
    if (batchReason.trim().length < 3) {
      setBatchError("批量驳回须填写至少 3 个字的原因");
      return;
    }
    const selectedItems = items.filter((item) => selection.isSelected(item.id));
    setBatchBusy(true);
    setBatchError("");
    setBatchSummary(null);
    try {
      const summary = await batchRejectReviews(
        selectedItems.map((item) => ({ id: item.id, version: item.version, status: item.status })),
        batchReason,
      );
      setBatchSummary(summary);
      selection.clear();
      setBatchReason("");
      list.refresh();
    } catch (batchErr) {
      setBatchError(batchErr instanceof Error ? batchErr.message : "批量驳回失败");
    } finally {
      setBatchBusy(false);
    }
  }

  async function runBatchDelete() {
    if (!canManage || batchBusy || selection.selectedIds.length === 0) return;
    if (batchReason.trim().length < 3) {
      setBatchError("批量删除须填写至少 3 个字的原因");
      return;
    }
    const selectedItems = items.filter((item) => selection.isSelected(item.id));
    const rejectedIds = selectedItems.filter((item) => item.status === "REJECTED").map((item) => item.id);
    const skipped = selectedItems.length - rejectedIds.length;
    setBatchBusy(true);
    setBatchError("");
    setBatchSummary(null);
    try {
      const summary: BatchResultSummary = rejectedIds.length
        ? await batchRecoverableDelete("provider-applications", rejectedIds, batchReason)
        : { ok: 0, failed: 0, errors: [] };
      if (skipped > 0) {
        summary.failed += skipped;
        summary.errors.unshift(`已跳过 ${skipped} 条：仅审核未通过的申请可删除`);
      }
      setBatchSummary(summary);
      selection.clear();
      setBatchReason("");
      list.refresh();
    } catch (batchErr) {
      setBatchError(batchErr instanceof Error ? batchErr.message : "批量删除失败");
    } finally {
      setBatchBusy(false);
    }
  }

  return <>
    <div className="admin-page-heading">
      <div>
        <p className="admin-eyebrow">宠托师审核</p>
        <h1>宠托师审核</h1>
        <p className="admin-muted">逐项核对申请后再人工决定。「维护」打开数据管理抽屉（改字段 / 归档 / 可恢复删除）；审核通过或退回请点行或「打开」进详情。仅未通过的申请可删除。</p>
      </div>
      {canManage ? <div className="admin-actions"><button type="button" className="admin-button primary" onClick={() => setDialog({ create: true })}>新增服务者申请</button></div> : statusBadge(list.filters.status as ReviewStatus)}
    </div>
    <section className="admin-panel">
      <div className="admin-panel-heading"><h2>申请队列</h2><span className="admin-muted">当前筛选 {total} 项</span></div>
      <AdminListControls
        list={list}
        trailing={showSelect ? (
          <AdminBatchToolbar
            selectedCount={selection.selectedCount}
            busy={batchBusy}
            reason={batchReason}
            onReasonChange={setBatchReason}
            reasonPlaceholder={canDecide ? "批量操作原因（至少 3 个字）" : "批量删除原因（至少 3 个字）"}
            onClear={selection.clear}
            primaryLabel={canDecide ? "批量不通过" : "批量删除未通过"}
            primaryDanger
            onPrimary={() => canDecide ? void runBatchReject() : void runBatchDelete()}
            extra={canDecide && canManage ? (
              <button type="button" className="admin-button danger" disabled={batchBusy || selection.selectedCount === 0 || batchReason.trim().length < 3} onClick={() => void runBatchDelete()}>
                批量删除未通过
              </button>
            ) : undefined}
            summary={batchSummary}
            error={batchError}
          />
        ) : undefined}
      />
      {error && <p className="admin-alert error" role="alert">{error}</p>}
      <div className="admin-table-wrap admin-domain-lists-enabled">
        <table className="admin-table">
          <thead>
            <tr>
              {showSelect && (
                <AdminSelectHeader
                  checked={selection.allPageSelected}
                  indeterminate={selection.somePageSelected}
                  disabled={batchBusy || loading || items.length === 0}
                  onChange={selection.togglePage}
                />
              )}
              <th>申请人</th>
              <th>服务区域</th>
              <th>服务宠物</th>
              <th>版本</th>
              <AdminSortHeader field="createdAt" label="提交时间" list={list} />
              <AdminSortHeader field="status" label="状态" list={list} />
              <AdminSortHeader field="updatedAt" label="更新时间" list={list} />
              <th scope="col" className="admin-actions-col">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr
                key={item.id}
                tabIndex={0}
                onClick={() => openDetail(item.id)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openDetail(item.id);
                  }
                }}
              >
                {showSelect && (
                  <AdminSelectCell
                    checked={selection.isSelected(item.id)}
                    disabled={batchBusy}
                    onChange={() => selection.toggle(item.id)}
                    label={`选择 ${item.applicantName || item.id}`}
                  />
                )}
                <td>{item.applicantName || shortId(item.id)}</td>
                <td>{item.districts?.join("、") || item.district || "—"}</td>
                <td>{item.species?.join("、") || "—"}</td>
                <td>v{item.version}</td>
                <td>{displayDate(item.createdAt)}</td>
                <td>{statusBadge(item.status)}</td>
                <td>{displayDate(item.updatedAt)}</td>
                <td className="admin-actions-col" onClick={(event) => event.stopPropagation()}>
                  <div className="admin-row-actions">
                    <button type="button" className="admin-button" disabled={batchBusy} onClick={(event) => { event.stopPropagation(); openDetail(item.id); }}>打开</button>
                    {canManage && (
                      <button
                        type="button"
                        className="admin-button ghost"
                        disabled={batchBusy}
                        title="数据维护：改申请记录字段、归档，或按规则可恢复删除。审核决定请用「打开」。"
                        onClick={(event) => { event.stopPropagation(); setDialog({ recordId: item.id }); }}
                      >
                        维护
                      </button>
                    )}
                    {canManage && item.status === "REJECTED" && (
                      <button type="button" className="admin-button danger" disabled={batchBusy} onClick={(event) => { event.stopPropagation(); setDialog({ recordId: item.id }); }}>删除</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loading ? <p className="admin-empty" role="status">正在加载申请…</p> : !items.length && !error && <p className="admin-empty">当前筛选下没有申请。</p>}
      <AdminPager total={total} page={page} onPageChange={setPage} pageSize={list.pageSize} onPageSizeChange={list.setPageSize} disabled={loading || batchBusy} />
    </section>
    {canManage && dialog && <AdminRecordDialog resource="provider-applications" recordId={dialog.recordId} create={dialog.create} onClose={() => setDialog(null)} onChanged={list.refresh} />}
  </>;
}

function toDateInput(value?: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

function DocumentMaintenanceCard({ applicationId, doc, onChanged }: { applicationId: string; doc: Document; onChanged: () => void }) {
  const [status, setStatus] = useState(doc.status);
  const [issuedAt, setIssuedAt] = useState(toDateInput(doc.issuedAt));
  const [expiresAt, setExpiresAt] = useState(toDateInput(doc.expiresAt));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef<{ sig: string; key: string } | null>(null);

  async function save() {
    if (busy) return;
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500) { setError("请填写 3～500 字的材料维护原因"); return; }
    const payload = {
      status,
      expectedStatus: doc.status,
      issuedAt: issuedAt ? `${issuedAt}T00:00:00.000Z` : null,
      expiresAt: expiresAt ? `${expiresAt}T23:59:59.000Z` : null,
      reason: trimmed,
    };
    const sig = JSON.stringify(payload);
    if (pending.current?.sig !== sig) pending.current = { sig, key: crypto.randomUUID() };
    setBusy(true); setError(""); setNotice("");
    try {
      await adminRequest(`/api/admin/reviews/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(doc.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "idempotency-key": pending.current.key },
        body: JSON.stringify(payload),
      });
      pending.current = null;
      setReason("");
      setNotice("材料状态与有效期已更新并写入审计。");
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新材料状态失败");
    } finally {
      setBusy(false);
    }
  }

  return <details className="admin-section" data-admin-doc-maintain={doc.id}>
    <summary className="admin-link-button">维护材料状态与有效期</summary>
    {error && <p className="admin-alert error" role="alert">{error}</p>}
    {notice && <p className="admin-alert" role="status">{notice}</p>}
    <div className="admin-form-grid">
      <label>材料状态<select className="admin-input" value={status} disabled={busy} onChange={(e) => setStatus(e.target.value)}>{Object.entries(documentStatusLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
      <label>出具日期<input className="admin-input" type="date" value={issuedAt} disabled={busy} onChange={(e) => setIssuedAt(e.target.value)} /></label>
      <label>到期日期<input className="admin-input" type="date" value={expiresAt} disabled={busy} onChange={(e) => setExpiresAt(e.target.value)} /></label>
      <label>维护原因<textarea className="admin-input" rows={2} maxLength={500} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} placeholder="说明核验或修改有效期原因（3～500字）" /></label>
      <div className="admin-actions"><button type="button" className="admin-button" disabled={busy || reason.trim().length < 3} onClick={() => void save()}>{busy ? "正在保存…" : "保存材料维护"}</button></div>
    </div>
  </details>;
}

function SupplementDocumentPanel({ applicationId, onChanged }: { applicationId: string; onChanged: () => void }) {
  const [type, setType] = useState<"HEALTH_REPORT" | "EXPERIENCE_PROOF" | "OTHER">("HEALTH_REPORT");
  const [file, setFile] = useState<File | null>(null);
  const [issuedAt, setIssuedAt] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [setAsHealthReport, setSetAsHealthReport] = useState(true);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pending = useRef<{ sig: string; key: string } | null>(null);

  async function upload() {
    if (busy) return;
    if (!file) { setError("请选择 PDF、JPEG、PNG 或 WebP 文件"); return; }
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500) { setError("请填写 3～500 字的补充说明"); return; }
    const sig = `${type}:${file.name}:${file.size}:${file.lastModified}:${issuedAt}:${expiresAt}:${setAsHealthReport}:${trimmed}`;
    if (pending.current?.sig !== sig) pending.current = { sig, key: crypto.randomUUID() };
    const form = new FormData();
    form.append("file", file);
    form.append("type", type);
    form.append("reason", trimmed);
    if (issuedAt) form.append("issuedAt", `${issuedAt}T00:00:00.000Z`);
    if (expiresAt) form.append("expiresAt", `${expiresAt}T23:59:59.000Z`);
    if (type === "HEALTH_REPORT" && setAsHealthReport) form.append("setAsHealthReport", "true");
    setBusy(true); setError(""); setNotice("");
    try {
      await adminRequest(`/api/admin/reviews/${encodeURIComponent(applicationId)}/documents`, {
        method: "POST",
        headers: { "idempotency-key": pending.current.key },
        body: form,
      });
      pending.current = null;
      setFile(null); setReason(""); setIssuedAt(""); setExpiresAt("");
      if (inputRef.current) inputRef.current.value = "";
      setNotice("资格材料已上传至私有目录并写入审计记录。");
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传资格材料失败");
    } finally {
      setBusy(false);
    }
  }

  return <details className="admin-section" data-admin-doc-supplement={applicationId}>
    <summary className="admin-link-button">后台补充资格材料</summary>
    <p className="admin-muted">以当前审核管理员身份补充归档材料（计算 SHA-256 并私有保存，不覆盖历史材料）。</p>
    {error && <p className="admin-alert error" role="alert">{error}</p>}
    {notice && <p className="admin-alert" role="status">{notice}</p>}
    <div className="admin-form-grid">
      <label>材料类型<select className="admin-input" value={type} disabled={busy} onChange={(e) => setType(e.target.value as "HEALTH_REPORT" | "EXPERIENCE_PROOF" | "OTHER")}><option value="HEALTH_REPORT">体检报告</option><option value="EXPERIENCE_PROOF">经验材料</option><option value="OTHER">其他材料</option></select></label>
      <label>选择文件（PDF / JPEG / PNG / WebP，10MB 内）<input ref={inputRef} className="admin-input" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <label>出具日期（可选）<input className="admin-input" type="date" value={issuedAt} disabled={busy} onChange={(e) => setIssuedAt(e.target.value)} /></label>
      <label>到期日期（可选）<input className="admin-input" type="date" value={expiresAt} disabled={busy} onChange={(e) => setExpiresAt(e.target.value)} /></label>
      {type === "HEALTH_REPORT" && <label><input type="checkbox" checked={setAsHealthReport} disabled={busy} onChange={(e) => setSetAsHealthReport(e.target.checked)} /> 同时设为本申请当前体检报告</label>}
      <label>补充说明<textarea className="admin-input" rows={2} maxLength={500} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} placeholder="说明补交材料的渠道和核对情况（3～500字）" /></label>
      <div className="admin-actions"><button type="button" className="admin-button" disabled={busy || !file || reason.trim().length < 3} onClick={() => void upload()}>{busy ? "正在上传…" : "上传资格材料"}</button></div>
    </div>
  </details>;
}

export function ReviewDetail({ id, demoReviewEnabled = false }: { id: string; demoReviewEnabled?: boolean }) {
  const router = useRouter();
  const pendingKey = useRef<{ signature: string; key: string } | null>(null);
  const backHref = useAdminListBack("/admin/reviews");
  const [application, setApplication] = useState<Application | null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [logs, setLogs] = useState<ReviewLog[]>([]);
  const [checks, setChecks] = useState<Checklist>(blankChecklist);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [approvalPrompt, setApprovalPrompt] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const data = await adminRequest<{ application: Application; documents: Document[]; reviewLogs: ReviewLog[] }>(`/api/admin/reviews/${encodeURIComponent(id)}`);
      setApplication(data.application); setDocuments(data.documents); setLogs(data.reviewLogs);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "申请详情加载失败"); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function decide(action: "APPROVE" | "REQUEST_MORE" | "REJECT", confirmedDemo = false) {
    if (!application || busy) return;
    if (action === "APPROVE" && !confirmedDemo && (application.missingRequirements?.length || !Object.values(checks).every(Boolean) || application.suspendedAt)) { setApprovalPrompt(true); setError(""); return; }
    if (!demoReviewEnabled && action === "APPROVE" && !Object.values(checks).every(Boolean)) { setApprovalPrompt(true); return; }
    if (!demoReviewEnabled && action !== "APPROVE" && !reason.trim()) { setError("退回补充或不通过时必须填写原因"); return; }
    setApprovalPrompt(false); setBusy(true); setError(""); setNotice("");
    try {
      const payload = { action, version: application.version, checklist: checks, reason: reason.trim() || undefined };
      const signature = JSON.stringify(payload);
      if (pendingKey.current?.signature !== signature) pendingKey.current = { signature, key: crypto.randomUUID() };
      const key = pendingKey.current.key;
      await adminRequest(`/api/admin/reviews/${encodeURIComponent(id)}/decision`, { ...writeRequest(payload), headers: { "content-type": "application/json", "Idempotency-Key": key } });
      pendingKey.current = null;
      setNotice(action === "APPROVE" ? application.suspendedAt ? "演示审核已通过；该服务方已停用，暂不可接单" : application.missingRequirements?.length || !Object.values(checks).every(Boolean) ? "演示强制通过：资料或清单未核实，已放行，可接单" : "审核已通过" : action === "REQUEST_MORE" ? demoReviewEnabled && !reason.trim() ? "已退回补充，演示操作已记录" : "已退回补充，原因已保存" : "已记录不通过决定");
      setReason(""); setChecks(blankChecklist); await load(); router.refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "审核没有完成"); }
    finally { setBusy(false); }
  }

  return <>
    <div className="admin-page-heading">
      <div>
        <Link className="admin-link-button" href={backHref}>← 返回申请队列</Link>
        <p className="admin-eyebrow">宠托师审核</p>
        <h1>宠托师审核详情</h1>
        <p className="admin-muted">申请 {shortId(id)}{application?.applicantName ? ` · ${application.applicantName}` : ""}。先核对资料，再在页面底部做决定。</p>
      </div>
      {application && statusBadge(application.status)}
    </div>
    {error && <p className="admin-alert error" role="alert">{error}</p>}
    {notice && <p className="admin-alert" role="status">{notice}</p>}
    {loading && !application ? <p className="admin-empty">正在加载申请…</p> : !application ? <button className="admin-button" onClick={() => void load()}>重试</button> : (
      <div className="admin-review-workspace">
          <section className="admin-panel">
            <div className="admin-panel-heading">
              <h2>{application.applicantName || "申请资料"}</h2>
              <span className="admin-badge">第 {application.version} 版</span>
            </div>
            <div className="admin-review-tags">
              <p><span className="admin-badge brand">需审</span> 服务类型、服务区域、出发点 / 半径、报价、体检报告</p>
              <p><span className="admin-badge">免审</span> 对外服务名、经验说明、经验附件、适用宠物（不经本队列）</p>
            </div>
            {Boolean(application.missingRequirements?.length) && (
              <p className={`admin-alert${demoReviewEnabled ? "" : " error"}`} role="status">
                {demoReviewEnabled ? "资料缺项（不影响演示审核）：" : "待补齐："}
                {application.missingRequirements?.join("、")}
              </p>
            )}
            <div className="admin-review-section">
              <h3>服务资料</h3>
              <dl className="admin-kv">
                <dt>服务区域</dt><dd>{application.districts?.join("、") || application.district || "未填写"}</dd>
                <dt>服务半径</dt><dd>{application.serviceRadiusM != null ? `${application.serviceRadiusM / 1000} 公里` : "未提供"}</dd>
                <dt>服务宠物</dt><dd>{application.species?.join("、") || "未填写"}</dd>
                <dt>服务类型</dt><dd>{application.serviceTypes?.map((type) => serviceLabels[type] || "其他服务").join("、") || "未填写"}</dd>
                <dt>经验说明</dt><dd>{application.bio || "未填写"}</dd>
              </dl>
            </div>
            <div className="admin-review-section">
              <h3>报价</h3>
              <p>{application.priceText || "申请尚未提供报价说明"}</p>
              {tiers(application.tierPricing).length ? (
                <dl className="admin-kv" style={{ marginTop: 10 }}>
                  {tiers(application.tierPricing).map((tier, index) => (
                    <div key={`${tier.maxDistanceM}-${index}`} style={{ display: "contents" }}>
                      <dt>{index === 0 ? "至" : "超过前一档，至"} {(tier.maxDistanceM / 1000).toFixed(1)} 公里</dt>
                      <dd>¥{(tier.priceCents / 100).toFixed(2)}</dd>
                    </div>
                  ))}
                </dl>
              ) : <p className="admin-muted">尚未提供阶梯报价。</p>}
            </div>
            <div className="admin-review-section">
              <h3>私有材料</h3>
              {documents.length ? (
                <div className="admin-list">
                  {documents.map((doc) => (
                    <div className="admin-list-item" key={doc.id}>
                      <strong>{doc.type === "HEALTH_REPORT" ? "体检报告" : doc.type === "EXPERIENCE_PROOF" ? "经验材料" : "其他材料"} · {documentStatusLabels[doc.status] || "状态待核实"}</strong>
                      <small>出具：{displayDate(doc.issuedAt)}；到期：{displayDate(doc.expiresAt)}</small>
                      <div>
                        {doc.previewUrl ? (
                          <>
                            <a className="admin-link-button" href={doc.previewUrl} target="_blank" rel="noreferrer">{doc.mimeType === "application/pdf" ? "查看资料文档" : "查看资料图片"} · {doc.originalName}</a>
                            {doc.mimeType.startsWith("image/") && (
                              <a href={doc.previewUrl} target="_blank" rel="noreferrer" className="admin-document-image">
                                <Image src={doc.previewUrl} alt={doc.originalName || "申请资料图片"} width={180} height={120} unoptimized />
                              </a>
                            )}
                          </>
                        ) : <small>暂无可查看的文件预览</small>}
                      </div>
                      <DocumentMaintenanceCard applicationId={id} doc={doc} onChanged={() => void load()} />
                    </div>
                  ))}
                </div>
              ) : <p className="admin-muted">尚未提交可查看材料。</p>}
              <SupplementDocumentPanel applicationId={id} onChanged={() => void load()} />
            </div>
            {application.reviewReason && (
              <div className="admin-review-section">
                <h3>最近审核原因</h3>
                <p>{application.reviewReason}</p>
              </div>
            )}
          </section>
          <section className="admin-panel">
            <h3>审核记录</h3>
            {logs.length ? (
              <div className="admin-timeline" style={{ marginTop: 14 }}>
                {logs.map((log) => (
                  <div className="admin-timeline-item" key={log.id}>
                    <strong>{reviewActionLabels[log.action] || "审核操作"} · 第{log.applicationVersion ?? "?"}</strong>
                    <small>{displayDate(log.createdAt)} · {log.admin?.displayName || "管理员"}</small>
                    {log.reason && <p>{log.reason}</p>}
                  </div>
                ))}
              </div>
            ) : <p className="admin-empty">暂无审核记录。</p>}
          </section>
          <section className="admin-panel">
            <h2>人工审核决定</h2>
            <p className="admin-muted" style={{ marginBottom: 15 }}>
              {demoReviewEnabled ? "路演演示：按钮可点；通过前会提示正式审核条件，清单与原因可选；每次操作都会记录。" : "点击通过可查看缺少的条件；退回和不通过须填写原因。"}
            </p>
            {demoReviewEnabled && application.status === "APPROVED" && !application.isListed && (
              <p className="admin-alert" role="status">演示审核已通过；该服务方已停用，暂不可接单。</p>
            )}
            <div className="admin-checks">
              {checklist.map((item) => (
                <label key={item.key}>
                  <input
                    type="checkbox"
                    checked={checks[item.key]}
                    disabled={busy || (!demoReviewEnabled && application.status !== "PENDING")}
                    onChange={(event) => setChecks((current) => ({ ...current, [item.key]: event.target.checked }))}
                  />
                  {item.label}
                </label>
              ))}
            </div>
            <label className="admin-field" style={{ margin: "18px 0" }}>
              处理原因
              <textarea
                value={reason}
                disabled={busy || (!demoReviewEnabled && application.status !== "PENDING")}
                onChange={(event) => setReason(event.target.value)}
                placeholder={demoReviewEnabled ? "可选：记录路演处理说明" : "退回补充时写明缺什么；不通过时写明原因"}
              />
            </label>
            <div className="admin-actions">
              <button className="admin-button trust" disabled={busy || (!demoReviewEnabled && application.status !== "PENDING")} onClick={() => void decide("APPROVE")}>通过</button>
              <button className="admin-button" disabled={busy || (!demoReviewEnabled && application.status !== "PENDING")} onClick={() => void decide("REQUEST_MORE")}>退回补充</button>
              <button className="admin-button danger" disabled={busy || (!demoReviewEnabled && application.status !== "PENDING")} onClick={() => void decide("REJECT")}>不通过</button>
            </div>
            {approvalPrompt && (
              <div className="admin-alert" role="status" style={{ marginTop: 14 }}>
                <strong>正式审核通过还需满足这些条件</strong>
                {Boolean(application.missingRequirements?.length) && <p>资料待补：{application.missingRequirements?.join("、")}</p>}
                {checklist.some((item) => !checks[item.key]) && <p>清单未核：{checklist.filter((item) => !checks[item.key]).map((item) => item.label).join("、")}</p>}
                {application.suspendedAt && <p>服务账号已停用，正式通过前需恢复。</p>}
                <p>{demoReviewEnabled ? "路演演示：资料或清单未核实也可强制通过，通过后立即可接单；未核实的缺项会记录在审核日志里。" : "请补齐资料并核对清单后再提交审核。"}</p>
                <div className="admin-actions" style={{ marginTop: 10 }}>
                  <button type="button" className="admin-button" onClick={() => setApprovalPrompt(false)}>返回核对</button>
                  {demoReviewEnabled && <button type="button" className="admin-button trust" disabled={busy} onClick={() => void decide("APPROVE", true)}>仍要演示通过</button>}
                </div>
              </div>
            )}
            {!demoReviewEnabled && application.status !== "PENDING" && <p className="admin-muted" style={{ marginTop: 12 }}>当前申请版本不是待审核状态，不能重复决定。</p>}
          </section>
      </div>
    )}
  </>;
}
