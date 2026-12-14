"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

const SPLASH_DURATION_MS = 2700;
const SPLASH_SESSION_KEY = "shanhai_splash_seen_v2";

export function AppCover({ signedIn }: { signedIn: boolean; displayName?: string | null }) {
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(3);
  const jumpedRef = useRef(false);

  const destination = signedIn ? "/mobile/home" : "/login?next=%2Fmobile%2Fhome";

  useEffect(() => {
    router.prefetch(destination);
  }, [destination, router]);

  const navigateNow = useCallback(
    (immediate = false) => {
      if (jumpedRef.current) return;
      jumpedRef.current = true;
      try {
        window.sessionStorage.setItem(SPLASH_SESSION_KEY, "1");
      } catch {
        // ignore storage errors
      }
      setOpening(true);
      if (immediate) {
        router.replace(destination);
        return;
      }
      window.setTimeout(() => {
        router.replace(destination);
      }, 260);
    },
    [destination, router],
  );

  useEffect(() => {
    let seen = false;
    try {
      seen = window.sessionStorage.getItem(SPLASH_SESSION_KEY) === "1";
    } catch {
      seen = false;
    }

    if (seen) {
      const quickTimer = window.setTimeout(() => navigateNow(true), 120);
      return () => window.clearTimeout(quickTimer);
    }

    const tick2 = window.setTimeout(() => setSecondsLeft(2), 900);
    const tick1 = window.setTimeout(() => setSecondsLeft(1), 1800);
    const autoJump = window.setTimeout(() => navigateNow(false), SPLASH_DURATION_MS);
    return () => {
      window.clearTimeout(tick2);
      window.clearTimeout(tick1);
      window.clearTimeout(autoJump);
    };
  }, [navigateNow]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " " || event.key === "Escape") {
        event.preventDefault();
        navigateNow(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigateNow]);

  return (
    <div
      className={`app-frame splash-screen-v2${opening ? " is-opening" : ""}`}
      role="region"
      aria-label="山海同栖开屏动画"
      onClick={() => navigateNow(false)}
    >
      <div className="splash-v2-overlay" />

      <div className="splash-v2-top">
        <button
          type="button"
          className="splash-v2-skip"
          onClick={(event) => {
            event.stopPropagation();
            navigateNow(false);
          }}
        >
          <span>跳过</span>
          <span>{secondsLeft}s</span>
        </button>
      </div>

      <div className="splash-v2-bottom">
        <div className="splash-v2-brand">
          <h1 className="splash-v2-title">
            <span>山海同栖</span>
            <span className="shanhai-seal" aria-hidden="true">栖</span>
          </h1>
          <p className="splash-v2-tagline">让每只宠物成为自己世界的主角</p>
        </div>

        <div className="splash-v2-progress-wrap" aria-hidden="true">
          <div className="splash-v2-progress-track">
            <div className="splash-v2-progress-fill" />
          </div>
          <span className="splash-v2-hint">正在翻开你的宠物手账…</span>
        </div>
      </div>
    </div>
  );
}
