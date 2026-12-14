"use client";

import type { ReactNode } from "react";

export type BatchResultSummary = {
  ok: number;
  failed: number;
  errors: string[];
};

type AdminBatchToolbarProps = {
  selectedCount: number;
  busy: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  reasonPlaceholder?: string;
  requireReason?: boolean;
  minReasonLength?: number;
  onClear: () => void;
  primaryLabel: string;
  primaryDanger?: boolean;
  onPrimary: () => void;
  summary?: BatchResultSummary | null;
  notice?: string;
  error?: string;
  extra?: ReactNode;
};

export function AdminBatchToolbar({
  selectedCount,
  busy,
  reason,
  onReasonChange,
  reasonPlaceholder = "批量操作原因（至少 3 个字）",
  requireReason = true,
  minReasonLength = 3,
  onClear,
  primaryLabel,
  primaryDanger = false,
  onPrimary,
  summary,
  notice,
  error,
  extra,
}: AdminBatchToolbarProps) {
  if (selectedCount <= 0 && !summary && !notice && !error) return null;

  const reasonOk = !requireReason || reason.trim().length >= minReasonLength;
  const canRun = selectedCount > 0 && !busy && reasonOk;

  return (
    <div className="admin-batch-toolbar" role="region" aria-label="批量操作">
      {selectedCount > 0 && (
        <>
          <span className="admin-muted admin-batch-count">已选 {selectedCount}</span>
          {requireReason && (
            <input
              className="admin-batch-reason"
              value={reason}
              onChange={(event) => onReasonChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
              minLength={minReasonLength}
              maxLength={1000}
              placeholder={reasonPlaceholder}
              disabled={busy}
              aria-label="操作原因"
            />
          )}
          <button type="button" className="admin-button ghost" disabled={busy} onClick={onClear}>
            清空
          </button>
          {extra}
          <button
            type="button"
            className={`admin-button${primaryDanger ? " danger" : " primary"}`}
            disabled={!canRun}
            onClick={onPrimary}
          >
            {busy ? "处理中…" : primaryLabel}
          </button>
        </>
      )}
      {error && (
        <p className="admin-alert error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="admin-alert" role="status">
          {notice}
        </p>
      )}
      {summary && (
        <p className="admin-alert" role="status">
          批量完成：成功 {summary.ok}，失败 {summary.failed}
          {summary.errors.length > 0 ? `。${summary.errors.slice(0, 5).join("；")}${summary.errors.length > 5 ? "…" : ""}` : ""}
        </p>
      )}
    </div>
  );
}

export function AdminSelectHeader({
  checked,
  indeterminate,
  disabled,
  onChange,
  label = "全选本页",
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: () => void;
  label?: string;
}) {
  return (
    <th scope="col" className="admin-select-col">
      <label className="admin-select-label">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          ref={(el) => {
            if (el) el.indeterminate = Boolean(indeterminate);
          }}
          onChange={onChange}
          aria-label={label}
        />
      </label>
    </th>
  );
}

export function AdminSelectCell({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <td className="admin-select-col" onClick={(event) => event.stopPropagation()}>
      <label className="admin-select-label">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} aria-label={label} />
      </label>
    </td>
  );
}
