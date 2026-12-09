"use client";

import { useEffect, useRef, useState } from "react";
import { adminRequest, displayDate, shortId } from "./client";
import { fulfillmentLabels, label } from "./labels";

type View = {
  canReverify: boolean; blockedReason: string | null;
  runs: Array<{ jobId: string; status: string; reason: string; createdAt: string; updatedAt: string; verificationId?: string; error?: string; retryKey?: string }>;
};
type Result = { jobId: string; verification: { id: string; version: number; fulfillmentState: string; reason: string | null }; replay: boolean };
const runLabels: Record<string, string> = { EXECUTING: "正在核验", SUCCEEDED: "核验已完成", FAILED: "未完成，可重试" };

export function AdminTaskReverify({ orderId, taskId, onChanged }: { orderId: string; taskId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const active = useRef(true);
  const writing = useRef(false);
  const sequence = useRef(0);
  const retry = useRef<{ reason: string; key: string } | null>(null);
  const url = `/api/admin/orders/${encodeURIComponent(orderId)}/tasks/${encodeURIComponent(taskId)}/reverify`;
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  async function load() {
    const seq = ++sequence.current;
    setLoading(true);
    try {
      const data = await adminRequest<View>(url);
      if (active.current && seq === sequence.current) { setView(data); setError(""); }
    } catch (cause) { if (active.current && seq === sequence.current) setError(cause instanceof Error ? cause.message : "核验记录读取失败"); }
    finally { if (active.current && seq === sequence.current) setLoading(false); }
  }
  async function run(existing?: { reason: string; key: string }) {
    if (writing.current) return;
    const trimmed = (existing?.reason ?? reason).trim();
    if (trimmed.length < 3 || trimmed.length > 500) { setError("请填写 3～500 字的重验原因"); return; }
    if (!existing && retry.current?.reason !== trimmed) retry.current = { reason: trimmed, key: crypto.randomUUID() };
    const request = existing ?? retry.current;
    if (!request) return;
    writing.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const result = await adminRequest<Result>(url, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": request.key }, body: JSON.stringify({ reason: request.reason }) });
      if (!active.current) return;
      retry.current = null;
      setMessage(`${result.replay ? "已取回" : "已生成"}第 ${result.verification.version} 版核验：${label(fulfillmentLabels, result.verification.fulfillmentState, "请查看核验说明")}。`);
      await load();
      if (active.current) onChanged();
    } catch (cause) {
      if (active.current) { const detail = cause instanceof Error ? cause.message : "重验未完成，请重试"; await load(); if (active.current) setError(detail); }
    } finally { writing.current = false; if (active.current) setBusy(false); }
  }

  return <details className="admin-section" data-admin-task-reverify={taskId} open={open} onToggle={event => {
    const next = event.currentTarget.open; setOpen(next);
    if (next && !view && !loading && !writing.current) void load();
  }}>
    <summary className="admin-link-button">重新核验与处理记录</summary>
    <p className="admin-muted">读取当前有效材料，重新运行规则和已配置的视觉核验。保留旧结论，不覆盖主人确认，也不会代替主人验收。</p>
    {loading && <p className="admin-muted" role="status">正在读取核验权限与记录…</p>}
    {error && <p className="admin-alert error" role="alert">{error}</p>}
    {message && <p className="admin-alert" role="status">{message}</p>}
    {view?.blockedReason && <p className="admin-muted">{view.blockedReason}</p>}
    {view?.canReverify && <div className="admin-form-grid">
      <label>重验原因<textarea className="admin-input" rows={2} maxLength={500} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} placeholder="说明为什么需要重新检查这项材料" /></label>
      <div className="admin-actions"><button type="button" className="admin-button" disabled={busy || loading || reason.trim().length < 3} onClick={() => void run()}>{busy ? "正在重新核验…" : "发起重新核验"}</button></div>
    </div>}
    {view && <div className="admin-actions"><button type="button" className="admin-link-button" disabled={busy || loading} onClick={() => void load()}>刷新处理记录</button></div>}
    {view?.runs.map(item => <div className="admin-section" key={item.jobId}>
      <strong>{runLabels[item.status] || "处理状态待核对"}</strong>
      <p>{item.reason}</p><p className="admin-muted">{displayDate(item.createdAt)} · 请求 {shortId(item.jobId)}</p>
      {item.verificationId && <a className="admin-link-button" href={`/admin/data?resource=verifications&recordId=${encodeURIComponent(item.verificationId)}`}>查看该版核验</a>}
      {item.error && <p className="admin-muted">{item.error}</p>}
      {item.retryKey && view.canReverify && <button className="admin-button" type="button" disabled={busy || loading} onClick={() => void run({ reason: item.reason, key: item.retryKey! })}>恢复这次重验</button>}
    </div>)}
    {view && !view.runs.length && <p className="admin-empty">暂无本账号发起的重验记录。</p>}
  </details>;
}
