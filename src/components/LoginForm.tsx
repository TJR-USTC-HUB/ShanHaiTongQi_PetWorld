"use client";
import { useEffect, useState } from "react";
import { StatusCard } from "@/components/ui";

function normalizePhone(raw: string): string {
  const text = raw.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/\u3000/g, " ").normalize("NFKC").replace(/[\s\u00a0-]/g, "");
  return /^\+?86(?=1[3-9]\d{9}$)/.test(text) ? text.replace(/^\+?86/, "") : text;
}
function normalizeCode(raw: string): string {
  return raw.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/\u3000/g, " ").normalize("NFKC").replace(/\s/g, "");
}

export type LoginFormProps = {
  initialError?: string;
  returnTo: string;
};

/** 主登录使用手机号；同时支持知乎账号一键登录。渐进增强：无 JS 时 form 直接 POST。 */
export function LoginForm({ initialError = "", returnTo }: LoginFormProps) {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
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
    window.location.replace(returnTo);
  };

  async function submit(normalizedPhone: string, normalizedCode: string) {
    setBusy(true);
    setError("");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: normalizedPhone, code: normalizedCode }),
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error?.message ?? "登录失败");
      const meResponse = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin", signal: controller.signal });
      if (!meResponse.ok) throw new Error("登录状态未能保存，请重试");
      const me = await meResponse.json().catch(() => null);
      if (!me?.data?.user?.id) throw new Error("登录状态未能保存，请重试");
      finishLogin();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        setError("网络请求超时（20 秒），请检查网络后重试");
      } else {
        setError(e instanceof Error ? e.message : "登录失败");
      }
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }

  return (
    <main className="login-v2-page">
      <div className="login-v2-shell">
        <header className="login-v2-hero">
          <div className="login-v2-wash" aria-hidden="true" />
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
            method="post"
            action="/api/auth/login"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              const form = new FormData(event.currentTarget);
              const rawPhone = String(form.get("phone") ?? phone);
              const rawCode = String(form.get("code") ?? code);
              const normalizedPhone = normalizePhone(rawPhone);
              const normalizedCode = normalizeCode(rawCode);
              if (!/^1[3-9]\d{9}$/.test(normalizedPhone)) { setError("请输入有效的 11 位手机号"); return; }
              if (!/^\d{6}$/.test(normalizedCode)) { setError("请输入 6 位数字验证码"); return; }
              setPhone(normalizedPhone);
              setCode(normalizedCode);
              void submit(normalizedPhone, normalizedCode);
            }}
          >
            <input type="hidden" name="next" value={returnTo} />
            <label className="login-v2-field">
              <span className="sr-only">手机号</span>
              <span className="login-v2-input-wrap">
                <svg className="login-v2-ico" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
                  <path d="M11 18h2" />
                </svg>
                <input
                  name="phone"
                  type="tel"
                  required
                  pattern="1[3-9][0-9]{9}"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="请输入 11 位手机号"
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={20}
                  aria-label="手机号"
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
                  name="code"
                  type="text"
                  required
                  pattern="[0-9]{6}"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="验证码（演示可用 246810）"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={10}
                  aria-label="验证码"
                />
              </span>
            </label>

            <button
              type="submit"
              className="login-v2-submit"
              disabled={busy}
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
              window.location.href = `/api/auth/zhihu/start?mode=login&next=${encodeURIComponent(returnTo)}`;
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
