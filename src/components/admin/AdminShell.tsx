"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import type { ReactNode } from "react";
import { adminRequest, type AdminIdentity } from "./client";
import "./admin-navigation.css";

type NavIconName = "metrics" | "usage" | "pets" | "pocket" | "keepsake" | "orders" | "reviews" | "complaints" | "issues" | "knowledge" | "users" | "data";

const NAV_ICON_PATHS: Record<NavIconName, string> = {
  metrics: "M3 3v18h18 M7 15l3-4 3 3 4-6",
  usage: "M12 3a9 9 0 1 0 9 9h-9V3z M12 8v4l3 2",
  pets: "M5 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M19 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M8 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M16 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M12 12c-3 0-5 2.5-5 5a3 3 0 0 0 5 2 3 3 0 0 0 5-2c0-2.5-2-5-5-5z",
  pocket: "M5 8h14l-1 11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 8z M8 8V6a4 4 0 0 1 8 0v2 M9 12h6",
  keepsake: "M4 5h16v14H4z M4 9h16 M9 5v14 M14 12l2 2 3-3.5",
  orders: "M6 3h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-2-2-3 2V4a1 1 0 0 1 1-1z M9 8h6 M9 12h6",
  reviews: "M12 3l2.5 5.5L20 10l-4 4 1 6-5-2.8L7 20l1-6-4-4 5.5-1.5z",
  complaints: "M21 12a8 8 0 1 1-3.6-6.7L21 3l-1 4.5A8 8 0 0 1 21 12z M12 9v4 M12 16h.01",
  issues: "M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01",
  knowledge: "M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2V5z M8 3v18 M12 8h4 M12 12h4",
  users: "M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M22 20v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8",
  data: "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"
};

function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg
      className="admin-nav-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={NAV_ICON_PATHS[name]} />
    </svg>
  );
}

function AdminNavigation({ admin }: { admin: AdminIdentity }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab");
  const onComplaints = pathname === "/admin/complaints" || pathname.startsWith("/admin/complaints/");
  const onPocket = pathname === "/admin/pocket" || pathname.startsWith("/admin/pocket/");
  const canReview = admin.role === "REVIEWER" || admin.role === "SUPER";
  const canSupport = admin.role === "SUPPORT" || admin.role === "SUPER";
  const isSuper = admin.role === "SUPER";

  const complaintsActive = onComplaints && tab !== "issues";
  const issuesActive = onComplaints && tab === "issues";
  const pocketActive = onPocket && tab !== "keepsake";
  const keepsakeActive = onPocket && tab === "keepsake";

  const navClass = (active: boolean) => "admin-nav admin-nav--svg".concat(active ? " active" : "");
  const isActive = (prefix: string, exclude?: () => boolean) => {
    if (exclude && exclude()) return false;
    return pathname === prefix || pathname.startsWith(prefix + "/");
  };

  return (
    <>
      <p className="admin-side-label" id="admin-nav-primary-label">陪伴与记忆</p>
      <nav className="admin-nav-group" aria-labelledby="admin-nav-primary-label">
        {canSupport && (
          <Link className={navClass(isActive("/admin/pets"))} href="/admin/pets" aria-current={isActive("/admin/pets") ? "page" : undefined}>
            <NavIcon name="pets" /><span>宠物档案</span>
          </Link>
        )}
        {canSupport && (
          <Link className={navClass(pocketActive)} href="/admin/pocket" aria-current={pocketActive ? "page" : undefined}>
            <NavIcon name="pocket" /><span>口袋与素材</span>
          </Link>
        )}
        {canSupport && (
          <Link className={navClass(keepsakeActive)} href="/admin/pocket?tab=keepsake" aria-current={keepsakeActive ? "page" : undefined}>
            <NavIcon name="keepsake" /><span>星海时光馆</span>
            {isSuper && <span className="admin-nav-tag">超管</span>}
          </Link>
        )}
      </nav>

      <p className="admin-side-label" id="admin-nav-support-label">照护服务</p>
      <nav className="admin-nav-group" aria-labelledby="admin-nav-support-label">
        {canSupport && (
          <Link className={navClass(isActive("/admin/orders"))} href="/admin/orders" aria-current={isActive("/admin/orders") ? "page" : undefined}>
            <NavIcon name="orders" /><span>订单管理</span>
          </Link>
        )}
        {canReview && (
          <Link className={navClass(isActive("/admin/reviews"))} href="/admin/reviews" aria-current={isActive("/admin/reviews") ? "page" : undefined}>
            <NavIcon name="reviews" /><span>注册审核</span>
          </Link>
        )}
        {canSupport && (
          <Link className={navClass(complaintsActive)} href="/admin/complaints" aria-current={complaintsActive ? "page" : undefined}>
            <NavIcon name="complaints" /><span>售后投诉</span>
          </Link>
        )}
        {canSupport && (
          <Link className={navClass(issuesActive)} href="/admin/complaints?tab=issues" aria-current={issuesActive ? "page" : undefined}>
            <NavIcon name="issues" /><span>履约工单</span>
          </Link>
        )}
      </nav>

      <p className="admin-side-label" id="admin-nav-platform-label">平台管理</p>
      <nav className="admin-nav-group" aria-labelledby="admin-nav-platform-label">
        <Link className={navClass(isActive("/admin/metrics"))} href="/admin/metrics" aria-current={isActive("/admin/metrics") ? "page" : undefined}>
          <NavIcon name="metrics" /><span>运营总览</span>
        </Link>
        <Link className={navClass(isActive("/admin/usage"))} href="/admin/usage" aria-current={isActive("/admin/usage") ? "page" : undefined}>
          <NavIcon name="usage" /><span>AI 用量与成本</span>
        </Link>
        {canReview && (
          <Link className={navClass(isActive("/admin/knowledge"))} href="/admin/knowledge" aria-current={isActive("/admin/knowledge") ? "page" : undefined}>
            <NavIcon name="knowledge" /><span>知识库审核</span>
          </Link>
        )}
        {canSupport && (
          <Link className={navClass(isActive("/admin/users"))} href="/admin/users" aria-current={isActive("/admin/users") ? "page" : undefined}>
            <NavIcon name="users" /><span>用户与账号管理</span>
          </Link>
        )}
        {isSuper && (
          <Link className={navClass(isActive("/admin/data"))} href="/admin/data" aria-current={isActive("/admin/data") ? "page" : undefined}>
            <NavIcon name="data" /><span>全业务数据管理</span>
          </Link>
        )}
      </nav>
    </>
  );
}

export function AdminShell({ admin, children }: { admin: AdminIdentity; children: ReactNode }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function logout() {
    setBusy(true); setError("");
    try { await adminRequest<{ ok: boolean }>("/api/admin/auth/logout", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() } }); router.replace("/admin/login"); router.refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "退出失败，请重试"); setBusy(false); }
  }

  return <div className="admin-app">
    <header className="admin-topbar"><Link className="admin-brand" href="/admin"><span className="admin-logo">栖</span><strong>山海同栖 · 人工后台</strong></Link><div className="admin-account"><span>{admin.displayName} · {admin.role === "SUPER" ? "超级管理员" : admin.role === "REVIEWER" ? "审核员" : "客服"}</span><button type="button" className="admin-link-button" onClick={() => void logout()} disabled={busy}>{busy ? "正在退出" : "退出"}</button></div></header>
    <aside className="admin-sidebar" aria-label="后台导航">
      <Suspense fallback={<div className="admin-nav-fallback" />}>
        <AdminNavigation admin={admin} />
      </Suspense>
      <p className="admin-side-foot">独立管理员登录<br />所有查看与决定留痕</p>
    </aside>
    <main className="admin-main" id="admin-main">{error && <div className="admin-alert error" role="alert">{error}</div>}{children}</main>
  </div>;
}
