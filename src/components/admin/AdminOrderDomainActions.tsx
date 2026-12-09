"use client";

import { useRef, useState } from "react";
import { adminRequest, shortId } from "./client";

const ALLOWED_ACTIVE_ORDER_STATES = new Set(["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"]);
const ALLOWED_REPORT_ORDER_STATES = new Set(["SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"]);

export function AdminEvidenceWithdrawAction({
  orderId,
  orderStatus,
  evidenceId,
  hasAcceptedReport,
  onChanged,
}: {
  orderId: string;
  orderStatus: string;
  evidenceId: string;
  hasAcceptedReport: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const pending = useRef<{ reason: string; key: string } | null>(null);

  const allowed = ALLOWED_ACTIVE_ORDER_STATES.has(orderStatus) && !hasAcceptedReport;
  if (!allowed) return null;

  async function submit() {
    if (busy) return;
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500) {
      setError("请填写 3～500 字的撤回原因");
      return;
    }
    if (pending.current?.reason !== trimmed) {
      pending.current = { reason: trimmed, key: crypto.randomUUID() };
    }
    const key = pending.current.key;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await adminRequest(`/api/admin/orders/${encodeURIComponent(orderId)}/evidences/${encodeURIComponent(evidenceId)}/withdraw`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ reason: trimmed }),
      });
      pending.current = null;
      setReason("");
      setMessage("材料已撤回，原图与哈希已保留用于审计。");
      setOpen(false);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "撤回材料失败，可按原请求重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="admin-section" data-admin-evidence-withdraw={evidenceId} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="admin-link-button">撤回错图</summary>
      <p className="admin-muted">仅移出有效核验材料，原件、水印图与哈希均永久保留并记录管理员审计。</p>
      {error && <p className="admin-alert error" role="alert">{error}</p>}
      {message && <p className="admin-alert" role="status">{message}</p>}
      <div className="admin-form-grid">
        <label>
          撤回原因
          <textarea
            className="admin-input"
            rows={2}
            maxLength={500}
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            placeholder="说明为何需要撤回这张图片（3～500字）"
          />
        </label>
        <div className="admin-actions">
          <button
            type="button"
            className="admin-button danger"
            disabled={busy || reason.trim().length < 3}
            onClick={() => void submit()}
          >
            {busy ? "正在撤回…" : "确认撤回材料"}
          </button>
        </div>
      </div>
    </details>
  );
}

export function AdminTaskEvidenceSupplement({
  orderId,
  orderStatus,
  taskId,
  hasAcceptedReport,
  onChanged,
}: {
  orderId: string;
  orderStatus: string;
  taskId: string;
  hasAcceptedReport: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [evidenceRole, setEvidenceRole] = useState<"SINGLE" | "BEFORE" | "AFTER">("SINGLE");
  const [file, setFile] = useState<File | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const pending = useRef<{ sig: string; key: string } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const canSupplement = ALLOWED_ACTIVE_ORDER_STATES.has(orderStatus) && !hasAcceptedReport;

  async function submit() {
    if (busy || !canSupplement) return;
    if (!file) {
      setError("请选择需要补交的 JPEG、PNG 或 WebP 图片");
      return;
    }
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500) {
      setError("请填写 3～500 字的补交原因");
      return;
    }
    const sig = `${evidenceRole}:${file.name}:${file.size}:${file.lastModified}:${trimmed}`;
    if (pending.current?.sig !== sig) {
      pending.current = { sig, key: crypto.randomUUID() };
    }
    const key = pending.current.key;
    const form = new FormData();
    form.append("file", file);
    form.append("evidenceRole", evidenceRole);
    form.append("reason", trimmed);

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await adminRequest<{ evidence: { id: string }; replay: boolean }>(
        `/api/admin/orders/${encodeURIComponent(orderId)}/tasks/${encodeURIComponent(taskId)}/evidences`,
        { method: "POST", headers: { "idempotency-key": key }, body: form },
      );
      pending.current = null;
      setFile(null);
      setReason("");
      if (inputRef.current) inputRef.current.value = "";
      setMessage(data.replay ? `已取回补交材料 ${shortId(data.evidence.id)}。` : `已补交材料 ${shortId(data.evidence.id)}（来源记为补充上传），请按需发起重新核验。`);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "补交材料失败，可重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="admin-section" data-admin-task-supplement={taskId} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="admin-link-button">后台补交任务材料</summary>
      <p className="admin-muted">以当前管理员身份补充上传图片（来源如实记为“补充上传”，不冒用宠托师身份，也不直接标记核验通过）。</p>
      {error && <p className="admin-alert error" role="alert">{error}</p>}
      {message && <p className="admin-alert" role="status">{message}</p>}
      {!canSupplement ? (
        <p className="admin-muted">{hasAcceptedReport ? "报告已验收，请通过售后处理。" : "订单尚未开始或已结束，不能补交履约材料。"}</p>
      ) : (
        <div className="admin-form-grid">
          <label>
            材料角色
            <select className="admin-input" value={evidenceRole} disabled={busy} onChange={(e) => setEvidenceRole(e.target.value as "SINGLE" | "BEFORE" | "AFTER")}>
              <option value="SINGLE">现场照片</option>
              <option value="BEFORE">前图</option>
              <option value="AFTER">后图</option>
            </select>
          </label>
          <label>
            选择图片（JPEG / PNG / WebP，10MB 内）
            <input ref={inputRef} className="admin-input" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          <label>
            补交原因
            <textarea className="admin-input" rows={2} maxLength={500} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} placeholder="说明补交材料来源与原因（3～500字）" />
          </label>
          <div className="admin-actions">
            <button type="button" className="admin-button" disabled={busy || !file || reason.trim().length < 3} onClick={() => void submit()}>
              {busy ? "正在上传…" : "上传补交材料"}
            </button>
          </div>
        </div>
      )}
    </details>
  );
}

export function AdminReportCorrection({
  orderId,
  orderStatus,
  latestVersion,
  latestSummary,
  hasVisit,
  onChanged,
}: {
  orderId: string;
  orderStatus: string;
  latestVersion: number;
  latestSummary: string | null;
  hasVisit: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(latestSummary ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const pending = useRef<{ sig: string; key: string } | null>(null);

  const canCorrect = hasVisit && ALLOWED_REPORT_ORDER_STATES.has(orderStatus);

  async function submit() {
    if (busy || !canCorrect) return;
    const trimmedSummary = summary.trim();
    const trimmedReason = reason.trim();
    if (trimmedSummary.length < 3 || trimmedSummary.length > 120) {
      setError("报告更正摘要需为 3～120 字");
      return;
    }
    if (trimmedReason.length < 3 || trimmedReason.length > 500) {
      setError("请填写 3～500 字的更正原因");
      return;
    }
    const sig = `${latestVersion}:${trimmedSummary}:${trimmedReason}`;
    if (pending.current?.sig !== sig) {
      pending.current = { sig, key: crypto.randomUUID() };
    }
    const key = pending.current.key;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await adminRequest<{ report: { id: string; version: number }; replay: boolean }>(
        `/api/admin/orders/${encodeURIComponent(orderId)}/reports/correct`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": key },
          body: JSON.stringify({ expectedLatestVersion: latestVersion, summary: trimmedSummary, reason: trimmedReason }),
        },
      );
      pending.current = null;
      setReason("");
      setMessage(data.replay ? `已取回报告第 ${data.report.version} 版。` : `已生成报告第 ${data.report.version} 版（保留全部历史版本，不代替主人验收）。`);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "生成更正版本失败，可重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="admin-section" data-admin-report-correct={orderId} open={open} onToggle={(e) => {
      const next = e.currentTarget.open;
      setOpen(next);
      if (next && !summary && latestSummary) setSummary(latestSummary);
    }}>
      <summary className="admin-link-button">生成新版本报告更正</summary>
      <p className="admin-muted">基于当前有效材料与最新核验生成第 {latestVersion + 1} 版草稿；保留全部旧版本（含已验收报告），不会代替主人验收。</p>
      {error && <p className="admin-alert error" role="alert">{error}</p>}
      {message && <p className="admin-alert" role="status">{message}</p>}
      {!canCorrect ? (
        <p className="admin-muted">当前订单尚未签退或已取消，暂不能生成报告更正版本。</p>
      ) : (
        <div className="admin-form-grid">
          <label>
            更正后的报告摘要（3～120字）
            <textarea className="admin-input" rows={2} maxLength={120} value={summary} disabled={busy} onChange={(e) => setSummary(e.target.value)} placeholder="简明说明本次照护实际完成情况与更正要点" />
          </label>
          <label>
            更正原因（记入审计与订单事件）
            <textarea className="admin-input" rows={2} maxLength={500} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} placeholder="说明为何需要生成新版本报告（3～500字）" />
          </label>
          <div className="admin-actions">
            <button type="button" className="admin-button" disabled={busy || summary.trim().length < 3 || reason.trim().length < 3} onClick={() => void submit()}>
              {busy ? "正在生成新版本…" : `生成第 ${latestVersion + 1} 版`}
            </button>
          </div>
        </div>
      )}
    </details>
  );
}
