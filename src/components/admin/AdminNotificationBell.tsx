"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { adminRequest } from "./client";

type NotificationItem = {
  id: string;
  title: string;
  hint: string;
  count: number;
  href: string;
  urgency: "high" | "normal";
};

type NotificationPayload = { total: number; items: NotificationItem[] };

function formatCount(value: number) {
  return value > 99 ? "99+" : String(value);
}

export function AdminNotificationBell() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState<NotificationPayload>({ total: 0, items: [] });

  const load = useCallback(async () => {
    try {
      const next = await adminRequest<NotificationPayload>("/api/admin/notifications");
      setData(next);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "待办未能刷新");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    void load();
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, load]);

  const total = data.total;
  const label = total > 0 ? `待处理事项 ${formatCount(total)} 件` : "暂无待处理事项";

  return (
    <div className="admin-notify" ref={rootRef}>
      <button
        type="button"
        className="admin-notify-bell"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Bell size={18} strokeWidth={1.85} aria-hidden="true" />
        {total > 0 && <span className="admin-notify-count">{formatCount(total)}</span>}
      </button>
      {open && (
        <div className="admin-notify-panel" role="dialog" aria-label="待处理事项">
          <div className="admin-notify-head">
            <strong>待处理事项</strong>
            <button type="button" className="admin-link-button" onClick={() => void load()} disabled={loading}>
              {loading ? "刷新中" : "刷新"}
            </button>
          </div>
          {error && <p className="admin-notify-error">{error}</p>}
          {loading && !data.items.length ? (
            <p className="admin-notify-empty">正在核对队列…</p>
          ) : !data.items.length ? (
            <p className="admin-notify-empty">当前没有需要你处理的流程。</p>
          ) : (
            <ul className="admin-notify-list">
              {data.items.map((item) => (
                <li key={item.id}>
                  <Link className="admin-notify-item" href={item.href} onClick={() => setOpen(false)}>
                    <span className={`admin-notify-badge${item.urgency === "high" ? " high" : ""}`}>{item.count}</span>
                    <span>
                      <strong>{item.title}</strong>
                      <small>{item.hint}</small>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
