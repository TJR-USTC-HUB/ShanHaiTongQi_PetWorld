"use client";

import { useEffect, useRef, type ReactNode } from "react";

// Keep the latest busy/onClose in refs so the mount-only body-lock/focus effect
// never rebinds (and never steals focus) on every parent render or keystroke.
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => { ref.current = value; });
  return ref;
}
import "./admin-native-drawer.css";

export function AdminNativeDrawer({ title, onClose, busy, children }: { title: string; onClose: () => void; busy?: boolean; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const busyRef = useLatest(busy);
  const onCloseRef = useLatest(onClose);

  // Mount-only: capture focus + lock body scroll. Typing in child inputs must
  // not re-run this effect (which previously re-focused the panel and restored
  // focus on every keystroke through inline callbacks).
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

  // Escape handling is separate and reads the latest busy/onClose via refs.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || busyRef.current) return;
      event.stopPropagation();
      onCloseRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busyRef, onCloseRef]);

  function trapFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab" || !panelRef.current) return;
    const focusables = panelRef.current.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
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

  return (
    <div
      className="admin-native-drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busyRef.current) onCloseRef.current(); }}
    >
      <div
        className="admin-native-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-native-drawer-title"
        tabIndex={-1}
        ref={panelRef}
        onKeyDown={trapFocus}
      >
        <header className="admin-native-drawer-header">
          <h2 id="admin-native-drawer-title">{title}</h2>
          <button type="button" className="admin-button" disabled={busy} onClick={onClose}>关闭</button>
        </header>
        <div className="admin-native-drawer-body">{children}</div>
      </div>
    </div>
  );
}
