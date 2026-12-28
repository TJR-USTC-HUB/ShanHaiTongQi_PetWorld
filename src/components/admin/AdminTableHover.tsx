"use client";

import { useEffect } from "react";

type Spring = { x: number; v: number; t: number; k: number; c: number };

function springAt(x: number): Spring {
  const k = 520;
  return { x, v: 0, t: x, k, c: 2 * Math.sqrt(k) * 0.7 };
}

function stepSpring(s: Spring, dt: number, eps = 0.05) {
  const n = Math.max(1, Math.ceil(dt * 240));
  const h = dt / n;
  for (let i = 0; i < n; i += 1) {
    s.v += (-s.k * (s.x - s.t) - s.c * s.v) * h;
    s.x += s.v * h;
  }
  if (Math.abs(s.v) < eps * 4 && Math.abs(s.x - s.t) < eps) {
    s.x = s.t;
    s.v = 0;
    return false;
  }
  return true;
}

function bindTableWrap(wrap: HTMLElement, reduce: MediaQueryList) {
  if (wrap.dataset.adminHl === "1") return () => undefined;
  const foundTable = wrap.querySelector("table.admin-table") as HTMLTableElement | null;
  if (!foundTable?.tBodies[0]) return () => undefined;
  const table: HTMLTableElement = foundTable;
  wrap.dataset.adminHl = "1";

  const hl = document.createElement("div");
  hl.className = "admin-table-hl";
  hl.setAttribute("aria-hidden", "true");
  hl.innerHTML = "<i></i>";
  wrap.insertBefore(hl, wrap.firstChild);

  const bar = springAt(0);
  let hot: HTMLTableRowElement | null = null;
  let shown = false;
  let raf = 0;
  let last = 0;

  const kick = () => {
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };

  function tick(now: number) {
    raf = 0;
    const dt = Math.min(0.04, (now - last) / 1000 || 0.016);
    last = now;
    const snap = reduce.matches;
    let busy = false;
    if (snap) {
      bar.x = bar.t;
      bar.v = 0;
    } else if (stepSpring(bar, dt)) {
      busy = true;
    }
    const x = table.offsetLeft - wrap.scrollLeft;
    hl.style.transform = `translate3d(${x}px,${bar.x.toFixed(2)}px,0)`;
    const head = table.tHead?.offsetHeight ?? 0;
    const clip = Math.max(0, wrap.scrollTop + head - bar.x);
    hl.style.clipPath = clip > 0 ? `inset(${clip.toFixed(1)}px -20px -20px -20px)` : "";
    if (busy) raf = requestAnimationFrame(tick);
  }

  function placeBar() {
    if (!hot?.isConnected) {
      hl.classList.remove("is-on", "is-ring");
      shown = false;
      if (hot) {
        hot.classList.remove("is-hot");
        hot = null;
      }
      return;
    }
    hl.style.width = `${table.offsetWidth}px`;
    hl.style.height = `${hot.offsetHeight}px`;
    const y = table.offsetTop + hot.offsetTop - wrap.scrollTop;
    bar.t = y;
    if (!shown || reduce.matches) {
      bar.x = y;
      bar.v = 0;
    }
    shown = true;
    hl.classList.add("is-on");
    kick();
  }

  function setHot(tr: HTMLTableRowElement | null, ring = false) {
    if (hot !== tr) {
      hot?.classList.remove("is-hot");
      hot = tr;
      hot?.classList.add("is-hot");
    }
    hl.classList.toggle("is-ring", Boolean(ring && tr));
    placeBar();
  }

  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const tr = (event.target as HTMLElement | null)?.closest?.("tbody tr") as HTMLTableRowElement | null;
    setHot(tr && table.contains(tr) ? tr : null);
  };
  const onLeave = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (!wrap.contains(event.relatedTarget as Node | null)) setHot(null);
  };
  const onFocusIn = (event: FocusEvent) => {
    const tr = (event.target as HTMLElement | null)?.closest?.("tbody tr") as HTMLTableRowElement | null;
    if (tr && event.target === tr) setHot(tr, true);
  };
  const onScroll = () => {
    if (hot) placeBar();
  };

  wrap.addEventListener("pointermove", onMove);
  wrap.addEventListener("pointerleave", onLeave);
  wrap.addEventListener("focusin", onFocusIn);
  wrap.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", placeBar);

  return () => {
    cancelAnimationFrame(raf);
    wrap.removeEventListener("pointermove", onMove);
    wrap.removeEventListener("pointerleave", onLeave);
    wrap.removeEventListener("focusin", onFocusIn);
    wrap.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", placeBar);
    hot?.classList.remove("is-hot");
    hl.remove();
    delete wrap.dataset.adminHl;
  };
}

export function AdminTableHover() {
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const cleanups = new Map<HTMLElement, () => void>();
    const root = document.getElementById("admin-main") ?? document.body;

    const scan = () => {
      const wraps = [...root.querySelectorAll<HTMLElement>(".admin-table-wrap")];
      for (const wrap of wraps) {
        if (cleanups.has(wrap)) continue;
        cleanups.set(wrap, bindTableWrap(wrap, reduce));
      }
      for (const [wrap, stop] of cleanups) {
        if (!wrap.isConnected) {
          stop();
          cleanups.delete(wrap);
        }
      }
    };

    scan();
    const observer = new MutationObserver(scan);
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const stop of cleanups.values()) stop();
      cleanups.clear();
    };
  }, []);
  return null;
}
