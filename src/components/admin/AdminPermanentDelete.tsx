"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminRequest } from "./client";

type PreviewData = {
  canPurge: boolean;
  jobId: string;
  recordedId: string;
  backupsToClear: number;
  filesToDelete: number;
  blockedReasons: string[];
  warnings: string[];
};

export type AdminPermanentDeleteProps = {
  resource: string;
  recordId: string;
  jobId: string;
  reason: string;
  onPurged: () => void;
  onBusyChange?: (busy: boolean) => void;
};

const asNumber = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export default function AdminPermanentDelete({ resource, recordId, jobId, reason, onPurged, onBusyChange }: AdminPermanentDeleteProps) {
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState("");
  const [confirmReason, setConfirmReason] = useState(reason);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const keyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setPreview(null);
    setError(null);
    setConfirmId("");
    setConfirmReason(reason);
    keyRef.current = null;
  }, [resource, recordId, jobId, reason]);

  const setBusySafe = useCallback(
    (value: boolean) => {
      setBusy(value);
      onBusyChange?.(value);
    },
    [onBusyChange],
  );

  const endpoint = useMemo(
    () => `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}/permanent-delete`,
    [resource, recordId],
  );

  const trimmedReason = confirmReason.trim();
  const canConfirm = Boolean(preview?.canPurge) && confirmId === recordId && trimmedReason.length >= 3;

  const handlePreview = async () => {
    if (busy) return;
    setBusySafe(true);
    setError(null);
    keyRef.current = null;
    try {
      const raw = await adminRequest<Record<string, unknown>>(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "PREVIEW", jobId }),
      });
      if (!mountedRef.current) return;
      setPreview({
        canPurge: raw?.canPurge === true,
        jobId: typeof raw?.jobId === "string" ? raw.jobId : jobId,
        recordedId: typeof raw?.recordedId === "string" ? raw.recordedId : recordId,
        backupsToClear: asNumber(raw?.backupsToClear),
        filesToDelete: asNumber(raw?.filesToDelete),
        blockedReasons: asStrings(raw?.blockedReasons),
        warnings: asStrings(raw?.warnings),
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setPreview(null);
      setError(err instanceof Error ? err.message : "预览失败");
    } finally {
      if (mountedRef.current) setBusySafe(false);
    }
  };

  const handlePurge = async () => {
    if (busy || !canConfirm) return;
    setBusySafe(true);
    setError(null);
    const signature = JSON.stringify({ resource, recordId, jobId, confirmId, reason: trimmedReason });
    if (keyRef.current === null) {
      keyRef.current = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${signature}-${Date.now()}`;
    }
    const idempotencyKey = keyRef.current;
    try {
      const raw = await adminRequest<Record<string, unknown>>(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          action: "EXECUTE",
          jobId,
          confirmation: confirmId,
          reason: trimmedReason,
          idempotencyKey,
        }),
      });
      if (!mountedRef.current) return;
      if (raw?.purged === true) {
        setBusySafe(false);
        onPurged();
      } else {
        setError(typeof raw?.message === "string" ? raw.message : "记录未被彻底删除，请重试");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : "彻底删除失败");
    } finally {
      if (mountedRef.current) setBusySafe(false);
    }
  };

  return (
    <div className="admin-section">
      <div>
        <button type="button" onClick={handlePreview} disabled={busy} className="admin-button">
          {busy && !preview ? "预览中…" : "预览彻底删除"}
        </button>
      </div>

      {error ? (
        <p className="admin-alert" role="alert">{error}</p>
      ) : null}

      {preview ? (
        <div>
          <div className="admin-kv"><span>记录 ID</span><span>{preview.recordedId}</span></div>
          <div className="admin-kv"><span>关联作业</span><span>{preview.jobId}</span></div>
          <div className="admin-kv"><span>待清备份数</span><span>{preview.backupsToClear}</span></div>
          <div className="admin-kv"><span>待删文件数</span><span>{preview.filesToDelete}</span></div>

          {preview.warnings.length ? (
            <div>
              <p>警告</p>
              <ul>{preview.warnings.map((warning, index) => (<li key={index}>{warning}</li>))}</ul>
            </div>
          ) : null}

          {preview.blockedReasons.length ? (
            <div>
              <p>阻断原因</p>
              <ul>{preview.blockedReasons.map((item, index) => (<li key={index}>{item}</li>))}</ul>
            </div>
          ) : null}

          {preview.canPurge ? (
            <div>
              <p className="admin-alert" role="alert">彻底删除后不可恢复</p>
              <label className="admin-field">
                <span>输入原记录 ID 以确认</span>
                <input
                  value={confirmId}
                  onChange={(event) => setConfirmId(event.target.value)}
                  disabled={busy}
                  autoComplete="off"
                  placeholder={recordId}
                />
              </label>
              <label className="admin-field">
                <span>操作原因（不少于 3 个字符）</span>
                <textarea
                  value={confirmReason}
                  onChange={(event) => setConfirmReason(event.target.value)}
                  disabled={busy}
                  rows={2}
                />
              </label>
              <button type="button" onClick={handlePurge} disabled={busy || !canConfirm} className="admin-button">
                彻底删除（不可恢复）
              </button>
            </div>
          ) : (
            <p className="admin-alert" role="alert">当前记录不可彻底删除，请先处理阻断原因。</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
