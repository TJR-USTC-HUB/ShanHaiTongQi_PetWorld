"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import type { ReactNode } from "react";
import { adminRequest, type AdminIdentity } from "./client";

export function AdminShell({ admin, children }: { admin: AdminIdentity; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canReview = admin.role === "REVIEWER" || admin.role === "SUPER";
  const canSupport = admin.role === "SUPPORT" || admin.role === "SUPER";

  async function logout() {
    setBusy(true); setError("");
    try { await adminRequest<{ ok: boolean }>("/api/admin/auth/logout", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() } }); router.replace("/admin/login"); router.refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "退出失败，请重试"); setBusy(false); }
  }

  return <div className="admin-app">
    <header className="admin-topbar"><Link className="admin-brand" href="/admin"><span className="admin-logo">栖</span><strong>山海同栖 · 人工后台</strong></Link><div className="admin-account"><span>{admin.displayName} · {admin.role === "SUPER" ? "超级管理员" : admin.role === "REVIEWER" ? "审核员" : "客服"}</span><button type="button" className="admin-link-button" onClick={() => void logout()} disabled={busy}>{busy ? "正在退出" : "退出"}</button></div></header>
    <aside className="admin-sidebar" aria-label="后台导航"><p className="admin-side-label">工作队列</p><Link className={`admin-nav${pathname.startsWith("/admin/metrics") ? " active" : ""}`} href="/admin/metrics">运营总览</Link><Link className={`admin-nav${pathname.startsWith("/admin/usage") ? " active" : ""}`} href="/admin/usage">AI 用量与成本</Link>{canReview && <Link className={`admin-nav${pathname.startsWith("/admin/reviews") ? " active" : ""}`} href="/admin/reviews">注册审核</Link>}{canReview && <Link className={`admin-nav${pathname.startsWith("/admin/knowledge") ? " active" : ""}`} href="/admin/knowledge">知识库审核</Link>}{canSupport && <Link className={`admin-nav${pathname.startsWith("/admin/complaints") ? " active" : ""}`} href="/admin/complaints">售后投诉</Link>}{canSupport && <Link className="admin-nav" href="/admin/complaints?tab=issues">履约工单</Link>}{canSupport && <Link className={`admin-nav${pathname.startsWith("/admin/orders") ? " active" : ""}`} href="/admin/orders">订单管理</Link>}{canSupport && <Link className={`admin-nav${pathname.startsWith("/admin/pets") ? " active" : ""}`} href="/admin/pets">宠物与口袋管理</Link>}{canSupport && <Link className={`admin-nav${pathname.startsWith("/admin/users") ? " active" : ""}`} href="/admin/users">用户与账号管理</Link>}{admin.role === "SUPER" && <Link className={`admin-nav${pathname.startsWith("/admin/data") ? " active" : ""}`} href="/admin/data">全业务数据管理</Link>}<p className="admin-side-foot">独立管理员登录<br />所有查看与决定留痕</p></aside>
    <main className="admin-main" id="admin-main">{error && <div className="admin-alert error" role="alert">{error}</div>}{children}</main>
  </div>;
}
