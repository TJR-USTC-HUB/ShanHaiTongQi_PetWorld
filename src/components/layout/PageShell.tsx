"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { HandHeart, MessageCircle, PawPrint, UserRound, Menu, ArrowRightLeft, Cat, Bell, Home } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { orderStatusLabels } from "@/lib/status-labels";

const ownerNav = [
  { href: "/assistant", label: "对话", icon: MessageCircle },
  { href: "/pets", label: "毛孩子", icon: PawPrint },
  { href: "/calendar", label: "喂养日历", icon: Home },
  { href: "/me", label: "我的", icon: UserRound },
];
const sitterNav = [
  { href: "/sitter/tasks", label: "任务", icon: HandHeart },
  { href: "/sitter/orders", label: "进行中", icon: MessageCircle },
  { href: "/sitter/me", label: "我的", icon: UserRound },
];
type ViewMode = "owner" | "sitter";
type History = { sessions?: Array<{ id: string; orderId: string | null; updatedAt: string }>; orders?: Array<{ id: string; status: string; serviceType: string; pet: { name: string; species?: string }; updatedAt: string; priceCents: number | null; reportsV13: Array<{ id: string; status: string }> }> };

export function PageShell({ children, title, eyebrow }: { children: ReactNode; title?: string; eyebrow?: string }) {
  const pathname = usePathname(); const [mode, setMode] = useState<ViewMode>("owner"); const [drawer, setDrawer] = useState(false); const [roleMenu, setRoleMenu] = useState(false); const [roleError, setRoleError] = useState(""); const [history, setHistory] = useState<History>({});
  const loadHistory = (nextMode: ViewMode) => { fetch(`/api/me/history?mode=${nextMode}`).then((r) => r.ok ? r.json() : null).then((body) => setHistory(body?.data ?? {})).catch(() => setHistory({})); };
  useEffect(() => { fetch("/api/auth/view-mode").then((r) => r.ok ? r.json() : null).then((body) => { const next: ViewMode = body?.data?.mode === "sitter" ? "sitter" : "owner"; setMode(next); loadHistory(next); }).catch(() => undefined); }, []);
  const switchMode = async (next: ViewMode) => {
    setRoleError("");
    try {
      const response = await fetch("/api/auth/view-mode", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next }) });
      const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      if (!response.ok) { setRoleError(body?.error?.message ?? "暂时无法切换身份"); return; }
      if ((body as { data?: { registrationRequired?: boolean; redirectTo?: string } })?.data?.registrationRequired) {
        setRoleMenu(false);
        window.location.assign((body as { data?: { redirectTo?: string } })?.data?.redirectTo ?? "/sitter/me");
        return;
      }
      setMode(next); setRoleMenu(false); loadHistory(next);
      // Each identity has a separate workspace. Switching to the sitter view
      // must leave the owner conversation immediately; otherwise the same
      // conversation remains visible under a different navigation shell.
      if (next === "sitter" && !pathname.startsWith("/sitter/")) {
        window.location.assign("/sitter/tasks");
      } else if (next === "owner" && (pathname.startsWith("/service") || pathname.startsWith("/sitter/"))) {
        window.location.assign("/assistant");
      }
    } catch { setRoleError("网络异常，身份没有切换"); }
  };
  const nav = mode === "owner" ? ownerNav : sitterNav;
  return <div className="app-frame"><header className="topbar"><button className="icon-button" aria-label="历史会话" onClick={() => { setDrawer(true); loadHistory(mode); }}><Menu size={20} /></button><div className="shell-identity"><strong>{mode === "owner" ? "小栖 · 照护管家" : "宠托师工作台"}</strong><small>{mode === "owner" ? "从一段对话开始" : "展示符合条件的可接取任务"}</small></div><div className="topbar-actions"><Link className="icon-button" aria-label="通知" href="/notifications"><Bell size={18} /></Link><button className="icon-button" aria-label="切换身份" onClick={() => { setRoleError(""); setRoleMenu((open) => !open); }}><ArrowRightLeft size={18} /></button></div></header>{roleMenu && <div className="role-popover"><p className="muted">切换身份视图</p><button className="text-button" onClick={() => void switchMode("owner")}>主人</button><button className="text-button" onClick={() => void switchMode("sitter")}>宠托师</button>{roleError && <p className="role-error" role="alert">{roleError}</p>}</div>}<main className="page-content">{eyebrow && <p className="eyebrow">{eyebrow}</p>}{title && <h1>{title}</h1>}{children}</main><nav className={`bottom-nav ${mode}`} aria-label="主导航">{nav.map(({ href, label, icon: Icon }) => <Link key={label} href={href} className={pathname.startsWith(href) ? "nav-item active" : "nav-item"}><Icon size={20} strokeWidth={1.75} /><span>{label}</span></Link>)}</nav><button className={`floating-cat${pathname.startsWith("/assistant") ? " assistant-cat" : ""}`} aria-label="打开我的" onClick={() => window.location.assign("/me")}><Cat size={22} /></button>{drawer && <div className="drawer-overlay" role="presentation" onClick={() => setDrawer(false)}><aside className="history-drawer" role="dialog" aria-label="历史记录" onClick={(event) => event.stopPropagation()}><div className="section-heading"><h2>{mode === "owner" ? "历史会话" : "已完成订单"}<button className="text-button" onClick={() => setDrawer(false)}>关闭</button></h2></div>{mode === "owner" ? (history.sessions?.length ? history.sessions.map((item) => <Link className="history-item" href={item.orderId ? `/orders/${item.orderId}` : `/assistant?conversationId=${item.id}`} key={item.id} onClick={() => setDrawer(false)}><strong>{item.orderId ? "照护订单对话" : "未下单会话"}</strong><span>{new Date(item.updatedAt).toLocaleString("zh-CN")}</span></Link>) : <p className="muted">还没有历史会话</p>) : (history.orders?.length ? history.orders.map((item) => <div className="history-item" key={item.id}><Link href={`/sitter/orders/${item.id}`} onClick={() => setDrawer(false)}><strong>{item.pet.name} · {item.serviceType === "CAT_HOME_VISIT" ? "猫咪上门照护" : item.serviceType}</strong><span>{new Date(item.updatedAt).toLocaleDateString("zh-CN")} · 验收状态：{orderStatusLabels[item.status as keyof typeof orderStatusLabels] ?? item.status} · {item.priceCents === null ? "待结算" : `收入 ¥${(item.priceCents / 100).toFixed(2)}`}</span></Link>{item.reportsV13[0] && <Link className="text-link" href={`/sitter/orders/${item.id}#service-report`} onClick={() => setDrawer(false)}>查看报告</Link>}</div>) : <p className="muted">还没有已完成订单</p>)}</aside></div>}</div>;
}
