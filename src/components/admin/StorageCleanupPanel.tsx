"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, displayDate, writeRequest } from "./client";

/**
 * SUPER-admin reversible storage cleanup panel.
 *
 * Drives GET/POST /api/admin/storage-cleanup. Preview is read-only; execute and
 * restore are explicit user actions only (never on mount). Files are moved to a
 * recoverable quarantine area, never permanently deleted. Job list is loaded
 * from the server so restore works in a fresh browser session.
 */

type CleanupJobStatus = "PREVIEW" | "EXECUTING" | "EXECUTED" | "FAILED" | "RESTORED" | "RESTORING" | "EXPIRED";

interface CleanupJobSummary {
  jobId: string;
  status: CleanupJobStatus;
  createdAt: string;
  expiresAt: string | null;
  reason: string;
  executeReason: string | null;
  restoreReason: string | null;
  counts: { candidates: number; moved: number; refused: number; restored: number };
}

interface JobListResponse {
  jobs: CleanupJobSummary[];
}

interface CleanupCandidate {
  key: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
}

interface PreviewResult {
  jobId: string;
  counts: { candidates: number; referenced: number; recent: number; unsafe: number; scanned: number };
  candidates: CleanupCandidate[];
  expiresAt: string;
}

interface ExecuteResult {
  jobId: string;
  status: "EXECUTED" | "FAILED";
  moved: { key: string; sha256: string; sizeBytes: number; mtimeMs: number }[];
  refused: { key: string; reason: string }[];
  alreadyMoved: number;
}

interface RestoreResult {
  jobId: string;
  status: "RESTORED" | "PARTIAL";
  restored: { key: string }[];
  refused: { key: string; reason: string }[];
}

const CANDIDATE_VIEW_CAP = 100;
const RESTORABLE: ReadonlySet<CleanupJobStatus> = new Set(["EXECUTED", "FAILED", "RESTORING"]);
// No fabricated reason: empty placeholder until a real reason is typed.
const REASON_FALLBACK_RESTORE = "";

const STATUS_LABELS: Record<CleanupJobStatus, string> = {
  PREVIEW: "预览中",
  EXECUTING: "执行中",
  EXECUTED: "已移入隔离区",
  FAILED: "失败",
  RESTORED: "已恢复",
  RESTORING: "恢复中",
  EXPIRED: "预览已过期",
};

/** Translate server refusal codes to Chinese; unknown codes are shown verbatim. */
const REFUSAL_LABELS: Record<string, string> = {
  REFERENCED: "仍被引用，已保留",
  CHANGED: "文件已变更，已跳过",
  MISSING: "文件不存在，已跳过",
  RESTORE_CONFLICT: "目标已存在同名文件，未覆盖",
  BACKUP_MISSING: "隔离区中未找到备份文件",
  QUARANTINE_CONFLICT: "隔离区已存在同名文件，未覆盖",
  FILE_CHANGED: "文件在操作期间发生变化",
  UNSAFE_PATH: "路径不安全，已跳过",
  RECENT: "属于近期文件，已保留",
  EXPIRED: "预览已过期",
  NOT_RESTORABLE: "当前状态不允许恢复",
  HASH_MISMATCH: "文件校验值不匹配",
};

function statusLabel(status: CleanupJobStatus): string {
  return STATUS_LABELS[status] ?? status;
}

function refusalLabel(code: string): string {
  if (!code) return "未知原因";
  return REFUSAL_LABELS[code] ?? code;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

function isExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const parsed = new Date(expiresAt).getTime();
  return Number.isFinite(parsed) && parsed <= Date.now();
}

function freshKey(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/**
 * Request-key map. Keys are bound to the exact payload (action, jobId, reason)
 * so a retry only reuses a key for byte-identical retried requests.
 */
interface ActionKey {
  signature: string;
  key: string;
}

function signatureFor(action: string, jobId: string | null, reason: string): string {
  return JSON.stringify([action, jobId, reason]);
}

function keyFor(map: Record<string, ActionKey>, action: string, jobId: string | null, reason: string): string {
  const sig = signatureFor(action, jobId, reason);
  const existing = map[sig];
  if (existing) return existing.key;
  const key = freshKey();
  map[sig] = { signature: sig, key };
  return key;
}

function dropKey(map: Record<string, ActionKey>, action: string, jobId: string | null, reason: string): void {
  delete map[signatureFor(action, jobId, reason)];
}

export function StorageCleanupPanel() {
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState("");

  const [jobs, setJobs] = useState<CleanupJobSummary[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState("");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState("");
  const [executeResult, setExecuteResult] = useState<ExecuteResult | null>(null);

  const [restoreReason, setRestoreReason] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);

  // Confirmed reason bound to the current preview; execute requires reason match.
  const [confirmedReason, setConfirmedReason] = useState<string | null>(null);

  const keysRef = useRef<{ preview: Record<string, ActionKey>; execute: Record<string, ActionKey>; restore: Record<string, ActionKey> }>({
    preview: {},
    execute: {},
    restore: {},
  });
  const jobsSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const restoreSeqRef = useRef(0);
  const executeSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const loadJobs = useCallback(() => {
    jobsSeqRef.current += 1;
    const seq = jobsSeqRef.current;
    setJobsLoading(true);
    setJobsError("");
    adminRequest<JobListResponse>("/api/admin/storage-cleanup")
      .then((data) => {
        if (!mountedRef.current || seq !== jobsSeqRef.current) return;
        setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      })
      .catch((reason2: unknown) => {
        if (!mountedRef.current || seq !== jobsSeqRef.current) return;
        setJobsError(errorMessage(reason2, "加载清理任务列表失败"));
      })
      .finally(() => {
        if (!mountedRef.current || seq !== jobsSeqRef.current) return;
        setJobsLoading(false);
      });
  }, []);

  // Read-only: load the current job list once on mount.
  useEffect(() => {
    mountedRef.current = true;
    loadJobs();
    return () => {
      mountedRef.current = false;
      jobsSeqRef.current += 1;
      previewSeqRef.current += 1;
      restoreSeqRef.current += 1;
      executeSeqRef.current += 1;
    };
  }, [loadJobs]);

  const selectedJob = jobs.find((job) => job.jobId === selectedJobId) ?? null;

  const previewReasonValid = reason.trim().length >= 3;
  const previewExpired = preview ? isExpired(preview.expiresAt) : false;
  // Execute requires: a live non-expired preview, a resolvable reason that
  // matches the one the preview was confirmed with, and no concurrent action.
  const reasonConfirmed =
    preview !== null && confirmedReason !== null && confirmedReason === reason.trim() && confirmedReason.length >= 3;
  const canExecute =
    preview !== null &&
    preview.counts.candidates > 0 &&
    !previewExpired &&
    !previewing &&
    !executing &&
    !restoring &&
    reasonConfirmed;

  function onReasonChange(value: string) {
    setReason(value);
    // Editing the reason invalidates the confirm gate and any pending preview.
    setPreviewing(false);
    // Also invalidate preview state and bump the sequence so an in-flight
    // preview response for the old reason cannot repopulate afterwards.
    setPreview(null);
    setConfirmedReason(null);
    setPreviewError("");
    setExecuteError("");
    previewSeqRef.current += 1;
    keysRef.current.preview = {};
  }

  function runPreview() {
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setPreviewError("请填写至少 3 个字符的操作原因");
      return;
    }
    previewSeqRef.current += 1;
    const seq = previewSeqRef.current;
    const requestKey = keyFor(keysRef.current.preview, "preview", null, trimmed);
    setPreviewing(true);
    setPreviewError("");
    setExecuteResult(null);
    setExecuteError("");
    setPreview(null);
    setConfirmedReason(null);
    adminRequest<PreviewResult>("/api/admin/storage-cleanup", writeRequest({ action: "preview", reason: trimmed, requestKey }))
      .then((data) => {
        if (!mountedRef.current || seq !== previewSeqRef.current) return;
        // Guard against stale reason: only bind if reason unchanged since start.
        if (reason.trim() !== trimmed) return;
        setPreview(data);
        loadJobs();
        setConfirmedReason(trimmed);
        dropKey(keysRef.current.preview, "preview", null, trimmed);
      })
      .catch((reasonErr: unknown) => {
        if (!mountedRef.current || seq !== previewSeqRef.current) return;
        setPreviewError(errorMessage(reasonErr, "生成预览失败"));
      })
      .finally(() => {
        if (!mountedRef.current || seq !== previewSeqRef.current) return;
        setPreviewing(false);
      });
  }

  function runExecute() {
    if (!preview || preview.counts.candidates <= 0) return;
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setExecuteError("请填写至少 3 个字符的操作原因");
      return;
    }
    if (isExpired(preview.expiresAt)) {
      setExecuteError("预览已过期，请重新预览");
      return;
    }
    if (!reasonConfirmed) {
      setExecuteError("操作原因已变更，请重新预览并确认后再执行");
      return;
    }
    const jobId = preview.jobId;
    executeSeqRef.current += 1;
    const seq = executeSeqRef.current;
    const requestKey = keyFor(keysRef.current.execute, "execute", jobId, trimmed);
    setExecuting(true);
    setExecuteError("");
    adminRequest<ExecuteResult>(
      "/api/admin/storage-cleanup",
      writeRequest({ action: "execute", jobId, reason: trimmed, requestKey }),
    )
      .then((data) => {
        if (!mountedRef.current || seq !== executeSeqRef.current) return;
        setExecuteResult(data);
        dropKey(keysRef.current.execute, "execute", jobId, trimmed);
        setPreview(null);
        setConfirmedReason(null);
        loadJobs();
      })
      .catch((reasonErr: unknown) => {
        if (!mountedRef.current || seq !== executeSeqRef.current) return;
        setExecuteError(errorMessage(reasonErr, "执行清理失败，可重试"));
      })
      .finally(() => {
        if (!mountedRef.current || seq !== executeSeqRef.current) return;
        setExecuting(false);
      });
  }

  function selectJob(job: CleanupJobSummary) {
    if (executing || restoring || previewing) return;
    setSelectedJobId(job.jobId);
    setExecuteResult(null);
    setExecuteError("");
    setRestoreResult(null);
    setRestoreError("");
    restoreSeqRef.current += 1;
    // Prefill exact prior restore reason for retries; otherwise blank so a real
    // reason must be entered (min 3 chars).
    setRestoreReason(job.restoreReason && job.restoreReason.trim().length >= 3 ? job.restoreReason : REASON_FALLBACK_RESTORE);
  }

  function onRestoreReasonChange(value: string) {
    setRestoreReason(value);
    // Invalidate the restore key bound to the old reason.
    keysRef.current.restore = {};
  }

  function runRestore(job: CleanupJobSummary) {
    const trimmed = restoreReason.trim();
    if (trimmed.length < 3) {
      setRestoreError("请填写至少 3 个字符的恢复原因");
      return;
    }
    restoreSeqRef.current += 1;
    const seq = restoreSeqRef.current;
    const jobId = job.jobId;
    const requestKey = keyFor(keysRef.current.restore, "restore", jobId, trimmed);
    setRestoring(true);
    setRestoreError("");
    adminRequest<RestoreResult>(
      "/api/admin/storage-cleanup",
      writeRequest({ action: "restore", jobId, reason: trimmed, requestKey }),
    )
      .then((data) => {
        if (!mountedRef.current || seq !== restoreSeqRef.current) return;
        setRestoreResult(data);
        dropKey(keysRef.current.restore, "restore", jobId, trimmed);
        loadJobs();
      })
      .catch((reasonErr: unknown) => {
        if (!mountedRef.current || seq !== restoreSeqRef.current) return;
        setRestoreError(errorMessage(reasonErr, "恢复失败，可重试"));
      })
      .finally(() => {
        if (!mountedRef.current || seq !== restoreSeqRef.current) return;
        setRestoring(false);
      });
  }

  const previewCandidates = preview ? preview.candidates.slice(0, CANDIDATE_VIEW_CAP) : [];
  const hiddenCandidates = preview ? Math.max(0, preview.candidates.length - previewCandidates.length) : 0;

  return (
    <section className="admin-panel" aria-label="可恢复存储清理">
      <div className="admin-panel-heading">
        <h2>可恢复存储清理</h2>
        <span className="admin-muted">不永久删除，只移入可恢复区，不释放备份占用空间</span>
      </div>

      <div className="admin-toolbar">
        <label className="admin-field" style={{ flex: "1 1 260px" }}>
          操作原因（至少 3 个字符）
          <input
            value={reason}
            onChange={(event) => onReasonChange(event.target.value)}
            placeholder="说明本次清理的原因"
            aria-label="操作原因"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button type="button" className="admin-button primary" onClick={runPreview} disabled={previewing || !previewReasonValid} aria-busy={previewing}>
          {previewing ? "正在生成预览" : "生成预览"}
        </button>
      </div>

      {previewError ? (
        <div role="alert" className="admin-alert error" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span>{previewError}</span>
          <button type="button" className="admin-button" onClick={runPreview} disabled={previewing || !previewReasonValid}>
            重试
          </button>
        </div>
      ) : null}

      {preview ? (
        <div className="admin-surface" style={{ marginTop: 12 }}>
          <div className="admin-panel-heading">
            <h3>预览结果</h3>
            <span className="admin-muted">过期时间 {displayDate(preview.expiresAt)}</span>
          </div>
          <ul className="admin-muted" style={{ margin: "6px 0", paddingLeft: 18 }}>
            <li>候选文件 {preview.counts.candidates} 个 · 已扫描 {preview.counts.scanned} 个</li>
            <li>保留（仍被引用）{preview.counts.referenced} 个</li>
            <li>保留（近期文件）{preview.counts.recent} 个</li>
            <li>保留（不安全路径）{preview.counts.unsafe} 个</li>
          </ul>
          {previewExpired ? (
            <p className="admin-alert attention" role="status">预览已过期，请重新生成预览后再执行。</p>
          ) : null}
          {!reasonConfirmed && !previewExpired ? (
            <p className="admin-alert attention" role="status">操作原因已变更或未确认，请重新生成预览后再执行。</p>
          ) : null}
          {preview.counts.candidates === 0 ? (
            <p className="admin-empty" role="status">当前没有可移入隔离区的候选文件，无需执行。</p>
          ) : (
            <ul className="admin-finding-list" aria-label="候选文件列表">
              {previewCandidates.map((candidate) => (
                <li key={candidate.key}>
                  <code>{candidate.key}</code>{" "}
                  <span className="admin-muted">{formatBytes(candidate.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          )}
          {hiddenCandidates > 0 ? (
            <p className="admin-muted">另有 {hiddenCandidates} 个候选未列出。</p>
          ) : null}
          <div className="admin-actions" style={{ marginTop: 8, flexWrap: "wrap", gap: 8 }}>
            <button type="button" className="admin-button primary" onClick={runExecute} disabled={!canExecute} aria-busy={executing}>
              {executing ? "正在移入隔离区" : "确认执行"}
            </button>
          </div>
        </div>
      ) : null}

      {executeError ? (
        <div role="alert" className="admin-alert error" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <span>{executeError}</span>
          <button type="button" className="admin-button" onClick={runExecute} disabled={!canExecute}>
            重试
          </button>
        </div>
      ) : null}

      {executeResult ? (
        <div className="admin-alert" role="status" style={{ marginTop: 8 }}>
          <p>
            已移入隔离区 {executeResult.moved.length} 个，拒绝 {executeResult.refused.length} 个（含 {executeResult.alreadyMoved} 个此前已移入）。
          </p>
          {executeResult.refused.length > 0 ? (
            <ul className="admin-muted" style={{ paddingLeft: 18 }}>
              {executeResult.refused.map((item) => (
                <li key={item.key}>
                  <code>{item.key}</code> · {refusalLabel(item.reason)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="admin-panel-heading" style={{ marginTop: 16 }}>
        <h3>清理任务列表</h3>
        <div className="admin-actions" style={{ gap: 8 }}>
          <button type="button" className="admin-button" onClick={loadJobs} disabled={jobsLoading} aria-busy={jobsLoading}>
            {jobsLoading ? "正在刷新" : "刷新列表"}
          </button>
        </div>
      </div>

      {jobsError ? (
        <div role="alert" className="admin-alert error" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span>{jobsError}</span>
          <button type="button" className="admin-button" onClick={loadJobs} disabled={jobsLoading}>
            重试
          </button>
        </div>
      ) : null}

      {!jobsLoading && !jobsError && jobs.length === 0 ? (
        <p className="admin-empty" role="status">暂无清理任务。</p>
      ) : null}

      {jobs.length > 0 ? (
        <ul className="admin-finding-list" aria-label="清理任务列表">
          {jobs.map((job) => {
            const selected = job.jobId === selectedJobId;
            return (
              <li key={job.jobId}>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                  <span className={`admin-badge${job.status === "FAILED" || job.status === "EXPIRED" ? " danger" : job.status === "RESTORED" ? " success" : " attention"}`}>
                    {statusLabel(job.status)}
                  </span>
                  <span className="admin-muted">创建 {displayDate(job.createdAt)}</span>
                  {job.expiresAt ? <span className="admin-muted">过期 {displayDate(job.expiresAt)}</span> : null}
                  <span className="admin-muted">
                    候选 {job.counts.candidates} · 已移入 {job.counts.moved} · 拒绝 {job.counts.refused} · 已恢复 {job.counts.restored}
                  </span>
                </div>
                {job.reason ? <p className="admin-muted" style={{ margin: "6px 0" }}>原始原因：{job.reason}</p> : null}
                {job.executeReason ? <p className="admin-muted" style={{ margin: "2px 0" }}>执行原因：{job.executeReason}</p> : null}
                {job.restoreReason ? <p className="admin-muted" style={{ margin: "2px 0" }}>恢复原因：{job.restoreReason}</p> : null}
                <div className="admin-actions" style={{ flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                  <button type="button" className="admin-button" onClick={() => selectJob(job)} aria-pressed={selected}>
                    {selected ? "已选择" : "选择"}
                  </button>
                </div>
                {selected ? (
                  <div className="admin-surface" style={{ marginTop: 8 }}>
                    {RESTORABLE.has(job.status) ? (
                      <>
                        <label className="admin-field" style={{ display: "block" }}>
                          恢复原因（至少 3 个字符）
                          <input
                            value={restoreReason}
                            onChange={(event) => onRestoreReasonChange(event.target.value)}
                            placeholder="说明恢复原因"
                            aria-label="恢复原因"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </label>
                        <div className="admin-actions" style={{ marginTop: 8, flexWrap: "wrap", gap: 8 }}>
                          <button
                            type="button"
                            className="admin-button primary"
                            onClick={() => runRestore(job)}
                            disabled={restoring || restoreReason.trim().length < 3}
                            aria-busy={restoring}
                          >
                            {restoring ? "正在恢复" : "恢复隔离文件"}
                          </button>
                        </div>
                      </>
                    ) : job.status === "RESTORED" ? (
                      <p className="admin-muted" role="status">该任务已恢复完成，无需重复操作。</p>
                    ) : (
                      <p className="admin-muted" role="status">当前状态不允许恢复。</p>
                    )}

                    {restoreError ? (
                      <div role="alert" className="admin-alert error" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
                        <span>{restoreError}</span>
                        <button
                          type="button"
                          className="admin-button"
                          onClick={() => runRestore(job)}
                          disabled={restoring || restoreReason.trim().length < 3}
                        >
                          重试
                        </button>
                      </div>
                    ) : null}

                    {restoreResult && restoreResult.jobId === job.jobId ? (
                      <div className="admin-alert" role="status" style={{ marginTop: 8 }}>
                        <p>
                          已恢复 {restoreResult.restored.length} 个，拒绝 {restoreResult.refused.length} 个，结果：{restoreResult.status === "RESTORED" ? "全部恢复" : "部分恢复"}。
                        </p>
                        {restoreResult.refused.length > 0 ? (
                          <ul className="admin-muted" style={{ paddingLeft: 18 }}>
                            {restoreResult.refused.map((item) => (
                              <li key={item.key}>
                                <code>{item.key}</code> · {refusalLabel(item.reason)}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {selectedJob ? (
        <p className="admin-muted" role="note" style={{ marginTop: 8 }}>
          所选任务：{statusLabel(selectedJob.status)} · 已移入 {selectedJob.counts.moved} · 拒绝 {selectedJob.counts.refused} · 已恢复 {selectedJob.counts.restored}
        </p>
      ) : null}
    </section>
  );
}

export default StorageCleanupPanel;
