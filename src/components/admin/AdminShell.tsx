"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import type { ReactNode } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  ClipboardList,
  Database,
  FileText,
  MessageSquareWarning,
  Orbit,
  PawPrint,
  PieChart,
  Sparkles,
  Users,
} from "lucide-react";
import { adminRequest, type AdminIdentity } from "./client";
import type { DemoRuntimeView } from "@/lib/contracts/demo-runtime";
import { AdminTableHover } from "./AdminTableHover";
import { AdminNotificationBell } from "./AdminNotificationBell";
import "./admin-navigation.css";

type NavIconName = "metrics" | "usage" | "pets" | "pocket" | "keepsake" | "orders" | "reviews" | "complaints" | "issues" | "knowledge" | "users" | "data";

const NAV_ICONS: Record<NavIconName, typeof PawPrint> = {
  metrics: BarChart3,
  usage: PieChart,
  pets: PawPrint,
  pocket: Sparkles,
  keepsake: Orbit,
  orders: ClipboardList,
  reviews: FileText,
  complaints: MessageSquareWarning,
  issues: AlertTriangle,
  knowledge: BookOpen,
  users: Users,
  data: Database,
};

function NavIcon({ name }: { name: NavIconName }) {
  const Icon = NAV_ICONS[name];
  return <Icon className="admin-nav-icon" size={20} strokeWidth={1.75} aria-hidden="true" focusable="false" />;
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
            <NavIcon name="reviews" /><span>宠托师审核</span>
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

function DemoPassToggle({
  initial,
  onError,
}: {
  initial: DemoRuntimeView;
  onError: (message: string) => void;
}) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);

  if (!view.envAllowed || !view.canToggle) return null;

  async function toggle() {
    if (busy) return;
    setBusy(true);
    onError("");
    try {
      const next = !view.enabled;
      const data = await adminRequest<{ demoRuntime: DemoRuntimeView }>("/api/admin/demo-runtime", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: next, idempotencyKey: crypto.randomUUID() }),
      });
      setView(data.demoRuntime);
      router.refresh();
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : "演示放行开关未更新");
    } finally {
      setBusy(false);
    }
  }

  return (
    <label className="admin-demo-toggle" title="开启后审核/履约可用测试资料放行；关闭则严格校验。可剔除模块：demo-runtime">
      <span className={`admin-demo-toggle-badge${view.enabled ? " on" : ""}`}>{view.enabled ? "演示放行 · 开" : "演示放行 · 关"}</span>
      <input
        type="checkbox"
        role="switch"
        aria-label="演示放行开关"
        checked={view.enabled}
        disabled={busy}
        onChange={() => void toggle()}
      />
    </label>
  );
}

export function AdminShell({
  admin,
  children,
  demoRuntime,
}: {
  admin: AdminIdentity;
  children: ReactNode;
  demoRuntime: DemoRuntimeView;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function logout() {
    setBusy(true); setError("");
    try { await adminRequest<{ ok: boolean }>("/api/admin/auth/logout", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() } }); router.replace("/admin/login"); router.refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "退出失败，请重试"); setBusy(false); }
  }

  return <div className="admin-app">
    <header className="admin-topbar">
      <Link className="admin-brand" href="/admin"><span className="admin-logo">栖</span><strong>山海同栖 · 人工后台</strong></Link>
      <div className="admin-account">
        <DemoPassToggle initial={demoRuntime} onError={setError} />
        <AdminNotificationBell />
        <span>{admin.displayName} · {admin.role === "SUPER" ? "超级管理员" : admin.role === "REVIEWER" ? "审核员" : "客服"}</span>
        <button type="button" className="admin-link-button" onClick={() => void logout()} disabled={busy}>{busy ? "正在退出" : "退出"}</button>
      </div>
    </header>
    {demoRuntime.enabled && (
      <div className="admin-demo-banner" role="status">
        当前为演示放行：缺资料可用测试占位通过，记录会标注演示/测试。关闭开关后恢复正式校验。
      </div>
    )}
    <aside className="admin-sidebar" aria-label="后台导航">
      <Suspense fallback={<div className="admin-nav-fallback" />}>
        <AdminNavigation admin={admin} />
      </Suspense>
      <p className="admin-side-foot">独立管理员登录<br />所有查看与决定留痕</p>
    </aside>
    <main className="admin-main" id="admin-main">{error && <div className="admin-alert error" role="alert">{error}</div>}{children}<AdminTableHover /></main>
  </div>;
}
