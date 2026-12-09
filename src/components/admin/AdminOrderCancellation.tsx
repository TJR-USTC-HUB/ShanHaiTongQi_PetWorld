"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";
import { label, orderStatusLabels } from "./labels";

// Safe admin-facing projection returned by GET /api/admin/orders/[id]/actions.
export type AdminCancellationRequest = {
  id: string;
  requestedById: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "DECLINED";
  decisionReason: string | null;
  decidedById: string | null;
  decidedByType: string | null;
  decidedAt: string | null;
  createdAt: string;
};

export type AdminCancellationView = {
  orderId: string;
  orderStatus: string;
  cancellations: AdminCancellationRequest[];
  pendingRequestId: string | null;
  canDecide: boolean;
  viewer: { id: string; role: string };
};

const STATUS_LABEL: Record<string, string> = {
  PENDING: "待处理",
  APPROVED: "已同意",
  DECLINED: "已拒绝",
};

const MIN_REASON = 3;

type Action = "CANCEL_APPROVE" | "CANCEL_DECLINE";

// A payload-bound idempotency key is bound to orderId + requestId + action + reason
// so retries of the same decision stay idempotent while a different payload rotates.
function makeKey(orderId: string, action: Action, requestId: string, reason: string): string {
  return `${orderId}:${action}:${requestId}:${reason}`;
}

export function AdminOrderCancellation({
  orderId,
  onChanged,
}: {
  orderId: string;
  onChanged?: () => void;
}) {
  const [view, setView] = useState<AdminCancellationView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const keyCache = useRef<{ payloadKey: string; idempotencyKey: string } | null>(null);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Reset interaction state when orderId changes so stale state cannot bleed
  // across orders (e.g. old reasons, cached keys, pending busy flag).
  useEffect(() => {
    setView(null);
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setBusyRequestId(null);
    setReasons({});
    keyCache.current = null;
    busyRef.current = false;
  }, [orderId]);

  const load = useCallback(async () => {
    const token = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await adminRequest<AdminCancellationView>(
        `/api/admin/orders/${encodeURIComponent(orderId)}/actions`,
      );
      // Ignore stale responses from a prior order or an older load call.
      if (mounted.current && token === requestSeq.current && data.orderId === orderId) {
        setView(data);
      }
    } catch (error) {
      if (mounted.current && token === requestSeq.current) {
        setLoadError(error instanceof Error ? error.message : "读取取消申请失败");
      }
    } finally {
      if (mounted.current && token === requestSeq.current) setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  const pending = useMemo(
    () => view?.cancellations.find((item) => item.status === "PENDING") ?? null,
    [view],
  );

  const history = useMemo(
    () => (view?.cancellations ?? []).filter((item) => item.status !== "PENDING"),
    [view],
  );

  const decide = useCallback(
    async (action: Action, requestId: string) => {
      if (busyRef.current) return;
      const reason = (reasons[requestId] ?? "").trim();
      if (reason.length < MIN_REASON) {
        setActionError("请填写至少 3 个字符的处理理由");
        return;
      }
      setActionError(null);
      busyRef.current = true;
      setBusyRequestId(requestId);
      const payloadKey = makeKey(orderId, action, requestId, reason);
      let idempotencyKey: string;
      const cached = keyCache.current;
      if (cached && cached.payloadKey === payloadKey) {
        idempotencyKey = cached.idempotencyKey;
      } else {
        idempotencyKey = crypto.randomUUID();
        keyCache.current = { payloadKey, idempotencyKey };
      }
      try {
        const init = writeRequest({ action, reason, requestId });
        const headers = new Headers(init.headers as HeadersInit);
        headers.set("Idempotency-Key", idempotencyKey);
        await adminRequest(`/api/admin/orders/${encodeURIComponent(orderId)}/actions`, {
          ...init,
          headers,
        });
        // Success: drop the retry key so the next decision starts fresh.
        keyCache.current = null;
        if (mounted.current) {
          setReasons((prev) => {
            const next = { ...prev };
            delete next[requestId];
            return next;
          });
        }
        await load();
        if (mounted.current) onChanged?.();
      } catch (error) {
        // Keep the cached key so a retry of the same payload stays idempotent.
        if (mounted.current) {
          setActionError(error instanceof Error ? error.message : "处理失败，请重试");
        }
      } finally {
        busyRef.current = false;
        if (mounted.current) setBusyRequestId(null);
      }
    },
    [orderId, reasons, load, onChanged],
  );

  if (loading && !view) {
    return (
      <section className="admin-panel">
        <p className="admin-empty" role="status">正在读取取消申请…</p>
      </section>
    );
  }

  if (loadError && !view) {
    return (
      <section className="admin-panel">
        <p className="admin-alert error" role="alert">
          {loadError}
        </p>
        <button type="button" className="admin-button" onClick={() => void load()}>
          重新加载
        </button>
      </section>
    );
  }

  const total = view?.cancellations.length ?? 0;

  return (
    <section className="admin-panel" aria-busy={loading || busyRequestId !== null}>
      <div className="admin-panel-heading">
        <h2>取消申请</h2>
        <span className="admin-muted">
          订单状态：{label(orderStatusLabels, view?.orderStatus, "待核实")}
        </span>
      </div>

      {loadError ? (
        <p className="admin-alert error" role="alert">
          {loadError}
        </p>
      ) : null}

      {total === 0 ? <p className="admin-muted">该订单暂无取消申请。</p> : null}

      {pending ? (
        <div className="admin-section">
          <div className="admin-panel-heading">
            <span className="admin-badge attention">{STATUS_LABEL.PENDING}</span>
            <span className="admin-muted">发起时间：{displayDate(pending.createdAt)}</span>
          </div>
          <dl className="admin-kv">
            <dt>申请编号</dt>
            <dd className="admin-order-id">{shortId(pending.id)}</dd>
            <dt>申请人</dt>
            <dd className="admin-order-id">{shortId(pending.requestedById)}</dd>
            <dt>理由</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{pending.reason}</dd>
          </dl>

          {view?.canDecide ? (
            <div className="admin-section">
              <label className="admin-field" htmlFor={`cancel-reason-${pending.id}`}>
                处理理由（至少 3 个字符）
                <textarea
                  id={`cancel-reason-${pending.id}`}
                  rows={2}
                  maxLength={500}
                  value={reasons[pending.id] ?? ""}
                  onChange={(event) =>
                    setReasons((prev) => ({ ...prev, [pending.id]: event.target.value }))
                  }
                  disabled={busyRequestId === pending.id}
                  placeholder="说明同意或拒绝的依据"
                />
              </label>
              <div className="admin-actions" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="admin-button primary"
                  disabled={busyRequestId === pending.id}
                  onClick={() => void decide("CANCEL_APPROVE", pending.id)}
                >
                  {busyRequestId === pending.id ? "处理中…" : "同意取消"}
                </button>
                <button
                  type="button"
                  className="admin-button danger"
                  disabled={busyRequestId === pending.id}
                  onClick={() => void decide("CANCEL_DECLINE", pending.id)}
                >
                  {busyRequestId === pending.id ? "处理中…" : "拒绝取消"}
                </button>
              </div>
            </div>
          ) : (
            <p className="admin-muted" style={{ marginTop: 8 }}>
              你没有权限处理该申请（仅超级管理员可处理）。
            </p>
          )}

          <p className="admin-muted" style={{ marginTop: 8, fontSize: 12 }}>
            提示：取消订单不代表自动退款。如需退款，请走售后投诉或退款流程单独处理。
          </p>
        </div>
      ) : null}

      {actionError ? (
        <p className="admin-alert error" role="alert">
          {actionError}
        </p>
      ) : null}

      {busyRequestId ? (
        <p className="admin-muted" role="status">
          正在提交处理结果…
        </p>
      ) : null}

      {history.length > 0 ? (
        <div className="admin-section">
          <h3>处理历史</h3>
          <div className="admin-list" style={{ marginTop: 10 }}>
            {history.map((item) => (
              <div className="admin-list-item" key={item.id}>
                <div className="admin-panel-heading">
                  <span
                    className={`admin-badge ${item.status === "APPROVED" ? "trust" : "danger"}`}
                  >
                    {STATUS_LABEL[item.status] ?? "状态待核实"}
                  </span>
                  <small className="admin-muted">发起：{displayDate(item.createdAt)}</small>
                </div>
                <div>理由：{item.reason}</div>
                {item.decisionReason ? <div>处理说明：{item.decisionReason}</div> : null}
                <small className="admin-muted">
                  处理人：{item.decidedByType === "ADMIN" ? "客服" : "参与者"}
                  {item.decidedById ? `（${shortId(item.decidedById)}）` : ""}
                  {item.decidedAt ? ` · ${displayDate(item.decidedAt)}` : ""}
                </small>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

export default AdminOrderCancellation;
