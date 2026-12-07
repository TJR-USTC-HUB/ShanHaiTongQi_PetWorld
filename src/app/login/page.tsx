"use client";
import { useEffect, useState } from "react";
import { Button, Card, Input, StatusCard } from "@/components/ui";
import { safeLoginReturn } from "@/lib/auth-navigation";

/** 主登录使用手机号；知乎资料授权在登录后独立连接。 */
export default function LoginPage() {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [zhihuEnabled, setZhihuEnabled] = useState(false);

  useEffect(() => {
    fetch("/api/auth/zhihu/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => { if (json?.data?.loginEnabled) setZhihuEnabled(true); })
      .catch(() => {});
  }, []);

  const finishLogin = () => { window.location.replace(safeLoginReturn(new URLSearchParams(window.location.search).get("next"), "/mobile/home")); };
  async function submit() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: phone.trim(), code: code.trim() }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "登录失败");
      finishLogin();
    } catch (e) { setError(e instanceof Error ? e.message : "登录失败"); } finally { setBusy(false); }
  }
  return (
    <main className="auth-page">
      <Card className="auth-card">
        <div className="brand-mark">山海同栖 · PET WORLD</div>
        <h1>让每只宠物成为自己世界的主角</h1>
        <p>用对话整理需求，逐项确认照护方案和服务进度。</p>
        {error && <StatusCard type="error" title="登录没有完成" description={error} />}
        <form className="form-stack login-form" onSubmit={(event) => { event.preventDefault(); if (phone && code && !busy) void submit(); }}>
          <label className="form-label">手机号<Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="输入手机号" inputMode="tel" autoComplete="tel" /></label>
          <label className="form-label">验证码<Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="演示验证码 246810" inputMode="numeric" autoComplete="one-time-code" /></label>
          <Button type="submit" disabled={busy || !phone || !code}>{busy ? "正在进入" : "进入山海同栖"}</Button>
        </form>
        <div className="divider">{zhihuEnabled ? "知乎一键登录" : "第三方账号"}</div>
        <Button
          type="button"
          variant="secondary"
          disabled={!zhihuEnabled || busy}
          onClick={() => {
            const next = safeLoginReturn(new URLSearchParams(window.location.search).get("next"), "/mobile/home");
            window.location.href = `/api/auth/zhihu/start?mode=login&next=${encodeURIComponent(next)}`;
          }}
          style={{ width: "100%" }}
        >
          {zhihuEnabled ? "使用知乎账号一键登录" : "知乎资料：请先登录，再前往“我的”连接"}
        </Button>
      </Card>
    </main>
  );
}
