"use client";
import { useEffect, useState } from "react";
import { StatusCard } from "@/components/ui";
import { safeLoginReturn } from "@/lib/auth-navigation";

/** 主登录使用手机号；同时支持知乎账号一键登录。 */
export default function LoginPage() {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [zhihuEnabled, setZhihuEnabled] = useState(false);

  useEffect(() => {
    fetch("/api/auth/zhihu/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.data?.loginEnabled) setZhihuEnabled(true);
      })
      .catch(() => {});
  }, []);

  const finishLogin = () => {
    window.location.replace(safeLoginReturn(new URLSearchParams(window.location.search).get("next"), "/mobile/home"));
  };

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: phone.trim(), code: code.trim() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "登录失败");
      finishLogin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "登录失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-v2-page">
      <div className="login-v2-shell">
        <header className="login-v2-hero">
          <div className="login-v2-wash" aria-hidden="true" />
          <span className="login-v2-badge">PET WORLD · 宠物生活手账</span>
          <div className="login-v2-logo-row">
            <h1 className="login-v2-calligraphy">山海同栖</h1>
            <span className="shanhai-seal login-v2-seal" aria-hidden="true">栖</span>
          </div>
          <svg className="login-v2-mountain" viewBox="0 0 180 20" fill="none" aria-hidden="true">
            <path d="M8 15 Q38 4 68 13 T128 11 T172 14" stroke="#d9a082" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="146" cy="6" r="3" fill="#e8724e" opacity="0.65" />
          </svg>
          <p className="login-v2-slogan">用温柔对话，记下毛孩子的每一次照护</p>
        </header>

        <section className="login-v2-card" aria-label="登录表单">
          <div className="login-v2-tape" aria-hidden="true" />
          <div className="login-v2-card-head">
            <h2>欢迎回到手账屋</h2>
            <p>整理照护需求、保存宠物档案、追踪上门服务进度</p>
          </div>

          {error && <StatusCard type="error" title="登录没有完成" description={error} />}

          <form
            className="login-v2-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (phone.trim() && code.trim() && !busy) void submit();
            }}
          >
            <label className="login-v2-field">
              <span className="sr-only">手机号</span>
              <span className="login-v2-input-wrap">
                <svg className="login-v2-ico" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
                  <path d="M11 18h2" />
                </svg>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="请输入 11 位手机号"
                  inputMode="tel"
                  autoComplete="tel"
                />
              </span>
            </label>

            <label className="login-v2-field">
              <span className="sr-only">验证码</span>
              <span className="login-v2-input-wrap">
                <svg className="login-v2-ico" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
                  <path d="M9.5 12l1.8 1.8L15 10" />
                </svg>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="验证码（演示可用 246810）"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                />
              </span>
            </label>

            <button
              type="submit"
              className="login-v2-submit"
              disabled={busy || !phone.trim() || !code.trim()}
            >
              <span>{busy ? "正在进入手账屋…" : "进入山海同栖"}</span>
              <svg className="login-v2-arrow" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </button>
          </form>

          <div className="login-v2-divider">
            <span>{zhihuEnabled ? "或使用合作账号一键进入" : "第三方账号"}</span>
          </div>

          <button
            type="button"
            className="login-v2-zhihu"
            disabled={!zhihuEnabled || busy}
            onClick={() => {
              const next = safeLoginReturn(new URLSearchParams(window.location.search).get("next"), "/mobile/home");
              window.location.href = `/api/auth/zhihu/start?mode=login&next=${encodeURIComponent(next)}`;
            }}
          >
            <span className="login-v2-zhihu-badge" aria-hidden="true">知</span>
            <span>{zhihuEnabled ? "知乎账号一键登录" : "知乎资料：请先登录后在“我的”连接"}</span>
          </button>
        </section>

        <footer className="login-v2-footer">
          让每只宠物成为自己世界的主角 · 暖纸手账护眼模式
        </footer>
      </div>
    </main>
  );
}
