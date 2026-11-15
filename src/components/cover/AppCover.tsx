"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronUp } from "lucide-react";

export function AppCover({ signedIn }: { signedIn: boolean; displayName?: string | null }) {
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const [dragOffset, setDragOffset] = useState(0);
  const startY = useRef<number | null>(null);
  const lastY = useRef<number | null>(null);
  const dragging = useRef(false);
  const wheelLocked = useRef(false);

  const destination = signedIn ? "/mobile" : "/login?next=%2Fmobile";

  // 封面停留时就预取登录页，上滑后不用再等
  useEffect(() => { router.prefetch(destination); }, [destination, router]);

  const enterLogin = useCallback(() => {
    if (opening) return;
    setOpening(true);
    window.setTimeout(() => {
      router.push(destination);
    }, 240);
  }, [destination, opening, router]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        enterLogin();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enterLogin]);

  const handlePointerDown = (event: React.PointerEvent) => {
    startY.current = event.clientY;
    lastY.current = event.clientY;
    dragging.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent) => {
    if (!dragging.current || startY.current === null || opening) return;
    lastY.current = event.clientY;
    const deltaY = startY.current - event.clientY;
    if (deltaY > 0) {
      setDragOffset(Math.min(deltaY * 0.55, 96));
    }
  };

  const handlePointerUp = (event: React.PointerEvent) => {
    if (!dragging.current || startY.current === null) return;
    const deltaY = startY.current - event.clientY;
    dragging.current = false;
    startY.current = null;
    setDragOffset(0);
    if (deltaY > 24 || Math.abs(deltaY) < 6) {
      enterLogin();
    }
  };

  // 浏览器中途取消手势（如系统接管）时，已经上滑够远就照样进入，不让用户白滑一次
  const handlePointerCancel = () => {
    if (!dragging.current || startY.current === null) return;
    const deltaY = startY.current - (lastY.current ?? startY.current);
    dragging.current = false;
    startY.current = null;
    setDragOffset(0);
    if (deltaY > 24) enterLogin();
  };

  const handleWheel = (event: React.WheelEvent) => {
    if (wheelLocked.current) return;
    if (Math.abs(event.deltaY) > 18) {
      wheelLocked.current = true;
      enterLogin();
    }
  };

  return (
    <div
      className={`app-frame cover-image-only${opening ? " is-opening" : ""}`}
      style={dragOffset > 0 ? { transform: `translateY(-${dragOffset}px)` } : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onWheel={handleWheel}
      role="button"
      tabIndex={0}
      aria-label="山海同栖封面，上滑或点击进入登录界面"
    >
      <div className="cover-top-header">
        <h1 className="cover-center-title">山海同栖</h1>
      </div>

      <div className="cover-bottom-swipe">
        <ChevronUp size={20} className="cover-swipe-arrow" />
        <span>上滑进入登录界面</span>
      </div>
    </div>
  );
}
