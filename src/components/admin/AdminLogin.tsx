"use client";

import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { adminRequest, type AdminIdentity } from "./client";

export function AdminLogin() {
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!username.trim() || !password) return;
    setBusy(true); setError("");
    try {
      const result = await adminRequest<{ admin: AdminIdentity }>("/api/admin/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: username.trim(), password }) });
      const next = params.get("next");
      const destination = next?.startsWith("/admin/") && !next.startsWith("/admin/login") ? next : result.admin.role === "SUPPORT" ? "/admin/complaints" : "/admin/reviews";
      window.location.assign(destination);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "登录失败，请重试"); }
    finally { setBusy(false); }
  }

  return <main className="admin-login-page"><section className="admin-login-panel"><span className="admin-logo">栖</span><p className="admin-eyebrow">山海同栖 · 人工后台</p><h1>管理员登录</h1><p className="admin-muted">使用独立管理员账号进入审核和售后工作队列。</p><form onSubmit={(event) => void submit(event)} className="admin-form"><label>用户名<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label><label>密码<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>{error && <p className="admin-alert error" role="alert">{error}</p>}<button className="admin-button primary" type="submit" disabled={busy}>{busy ? "正在验证" : "登录后台"}</button></form></section></main>;
}
