"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";

type User = { id: string; displayName: string; role: "USER" | "ADMIN"; demoKey?: string | null };

export function MyAccountPanel() {
  const [user, setUser] = useState<User>();
  const [mode, setMode] = useState<"owner" | "sitter">("owner");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([fetch("/api/auth/me", { cache: "no-store" }), fetch("/api/auth/view-mode", { cache: "no-store" })]).then(async ([userResponse, modeResponse]) => {
      const userBody = await userResponse.json(); const modeBody = await modeResponse.json();
      if (!userResponse.ok) throw new Error(userBody.error?.message ?? "账号信息加载失败");
      setUser(userBody.data.user as User); setMode(modeBody.data?.mode === "sitter" ? "sitter" : "owner");
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "账号信息加载失败"));
  }, []);
  async function switchMode(next: "owner" | "sitter") {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/view-mode", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "角色切换失败");
      if (body.data?.registrationRequired) { window.location.assign(body.data.redirectTo ?? "/sitter/me"); return; }
      setMode(next); window.location.assign(next === "sitter" ? "/sitter/tasks" : "/assistant");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "角色切换失败"); }
    finally { setBusy(false); }
  }
  async function logout() {
    setBusy(true); setError("");
    try { const response = await fetch("/api/auth/logout", { method: "POST" }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "退出登录失败"); window.location.assign("/login"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "退出登录失败"); setBusy(false); }
  }
  if (error && !user) return <ErrorState title={error} />;
  if (!user) return <LoadingState title="正在加载账号信息" />;
  return <div className="stack" data-testid="my-account">
    <Card className="account-card"><div className="hero-avatar" aria-hidden="true">{user.displayName.slice(0, 1)}</div><div><h2>{user.displayName}</h2><p className="muted">{user.role === "ADMIN" ? "管理员" : "主人账号"}</p></div></Card>
    <Card><h2>角色视图</h2><p className="muted">当前视图：{mode === "owner" ? "主人" : "宠托师"}</p><div className="quick-actions"><Button variant={mode === "owner" ? "primary" : "secondary"} onClick={() => void switchMode("owner")} disabled={busy}>主人端</Button><Button variant={mode === "sitter" ? "trust" : "secondary"} onClick={() => void switchMode("sitter")} disabled={busy}>宠托师端</Button></div></Card>
    <Card><h2>订单与服务</h2><p className="muted">从这里查看所有撮合单、进度、证据和验收。</p><Link className="ui-button ui-button-secondary" href="/orders">查看我的订单</Link></Card>
    {user.role === "ADMIN" && <Card><h2>运营工作台</h2><p className="muted">查看订单事件、工单和 Agent 动作。</p><Link className="ui-button ui-button-secondary" href="/admin">打开管理后台</Link></Card>}
    {error && <StatusCard type="error" title="操作没有完成" description={error} />}
    <Button variant="ghost" onClick={() => void logout()} disabled={busy}>{busy ? "正在处理" : "退出登录"}</Button>
  </div>;
}
