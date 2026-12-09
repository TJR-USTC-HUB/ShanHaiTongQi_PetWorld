"use client";

import { useState } from "react";

export const ADMIN_PAGE_SIZE = 20;
export const ADMIN_PAGE_SIZES = [10, 20, 50, 100] as const;

export function useAdminPage<T>(rows: T[], filterKey: string, compare?: (left: T, right: T) => number) {
  const [pageSize, setSize] = useState(ADMIN_PAGE_SIZE);
  const sorted = compare ? [...rows].sort(compare) : rows;
  const [selection, setSelection] = useState({ key: filterKey, page: 1 });
  if (selection.key !== filterKey) setSelection({ key: filterKey, page: 1 });
  const page = Math.min(selection.key === filterKey ? selection.page : 1, Math.max(1, Math.ceil(rows.length / pageSize)));
  return { page, setPage: (next: number) => setSelection({ key: filterKey, page: next }), pageSize, setPageSize: (size: number) => { setSize(size); setSelection({ key: filterKey, page: 1 }); }, items: sorted.slice((page - 1) * pageSize, page * pageSize) };
}

export function AdminPager({ total, page, onPageChange, pageSize = ADMIN_PAGE_SIZE, onPageSizeChange, totalLabel = "共", disabled = false }: { total: number; page: number; onPageChange: (page: number) => void; disabled?: boolean; totalLabel?: string; pageSize?: number; onPageSizeChange?: (size: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.max(1, Math.min(page, pages));
  const [jumpText, setJumpText] = useState("");
  const numbers = Array.from(new Set([1, current - 1, current, current + 1, pages])).filter((value) => value >= 1 && value <= pages).sort((a, b) => a - b);
  const submitJump = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (disabled) return;
    const parsed = Number.parseInt(jumpText.trim(), 10);
    if (!Number.isFinite(parsed)) return;
    const target = Math.max(1, Math.min(parsed, pages));
    setJumpText("");
    if (target !== current) onPageChange(target);
  };
  return <nav className="admin-pager" aria-label="列表分页">
    <span className="admin-muted" aria-live="polite">{totalLabel} {total} 条记录 · 第 {current} / {pages} 页{!onPageSizeChange && `（每页 ${pageSize} 条）`}</span>
    <div className="admin-actions">
      {onPageSizeChange && <label className="admin-page-size">每页 <select aria-label="每页条数" value={pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}>{ADMIN_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}条</option>)}</select></label>}
      <button className="admin-button" type="button" disabled={disabled || current <= 1} onClick={() => onPageChange(current - 1)}>上一页</button>
      {numbers.map((value, index) => <span className="admin-pager-number" key={value}>{index > 0 && value - numbers[index - 1] > 1 && <span aria-hidden="true">…</span>}<button className={`admin-button${value === current ? " primary" : ""}`} type="button" aria-label={`第 ${value} 页`} aria-current={value === current ? "page" : undefined} disabled={disabled || value === current} onClick={() => onPageChange(value)}>{value}</button></span>)}
      <button className="admin-button" type="button" disabled={disabled || current >= pages} onClick={() => onPageChange(current + 1)}>下一页</button>
      <form className="admin-pager-jump" onSubmit={submitJump}>
        <span className="admin-muted">跳至</span>
        <input
          className="admin-pager-input"
          type="number"
          inputMode="numeric"
          min={1}
          max={pages}
          placeholder={String(current)}
          aria-label="跳转页码"
          disabled={disabled || pages <= 1}
          value={jumpText}
          onChange={(event) => setJumpText(event.target.value.replace(/[^\d]/g, ""))}
        />
        <span className="admin-muted">页</span>
        <button className="admin-button" type="submit" disabled={disabled || pages <= 1 || !jumpText.trim()}>跳转</button>
      </form>
    </div>
  </nav>;
}
