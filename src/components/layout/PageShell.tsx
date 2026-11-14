"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, HandHeart, MessageCircle, PawPrint, UserRound, ChevronDown, Menu, ArrowRightLeft, Cat } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

type Pet = { id: string; name: string; species: string };
const ownerNav = [
  { href: "/assistant", label: "对话", icon: MessageCircle },
  { href: "/pets", label: "毛孩子", icon: PawPrint },
  { href: "/calendar", label: "喂养日历", icon: Home },
  { href: "/me", label: "我的", icon: UserRound },
];
const sitterNav = [
  { href: "/service/tasks", label: "任务", icon: HandHeart },
  { href: "/service/orders", label: "任务线", icon: MessageCircle },
  { href: "/me", label: "我的", icon: UserRound },
];
type ViewMode = "owner" | "sitter";
type History = { sessions?: Array<{ id: string; orderId: string | null; updatedAt: string }>; orders?: Array<{ id: string; status: string; serviceType: string; pet: { name: string; species?: string }; updatedAt: string; priceCents: number | null; reportsV13: Array<{ id: string; status: string }> }> };

export function PageShell({ children, title, eyebrow }: { children: ReactNode; title?: string; eyebrow?: string }) {
  const pathname = usePathname(); const [pets, setPets] = useState<Pet[]>([]); const [current, setCurrent] = useState<Pet | null>(null); const [mode, setMode] = useState<ViewMode>("owner"); const [drawer, setDrawer] = useState(false); const [roleMenu, setRoleMenu] = useState(false); const [history, setHistory] = useState<History>({});
  const loadHistory = (nextMode: ViewMode) => { fetch(`/api/me/history?mode=${nextMode}`).then((r) => r.ok ? r.json() : null).then((body) => setHistory(body?.data ?? {})).catch(() => setHistory({})); };
  useEffect(() => { fetch("/api/pets").then((r) => r.ok ? r.json() : null).then((body) => { const list = body?.data?.pets ?? []; setPets(list); setCurrent(list[0] ?? null); }).catch(() => undefined); fetch("/api/auth/view-mode").then((r) => r.ok ? r.json() : null).then((body) => { const next: ViewMode = body?.data?.mode === "sitter" ? "sitter" : "owner"; setMode(next); loadHistory(next); }).catch(() => undefined); }, []);
  const switchMode = async (next: ViewMode) => { const response = await fetch("/api/auth/view-mode", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next }) }); if (!response.ok) return; setMode(next); setRoleMenu(false); loadHistory(next); };
  const nav = mode === "owner" ? ownerNav : sitterNav;
  const petHref = current ? `/pet/${current.id}` : "/onboarding";
  return <div className="app-frame"><header className="topbar"><button className="icon-button" aria-label="历史会话" onClick={() => { setDrawer(true); loadHistory(mode); }}><Menu size={20} /></button><Link href={mode === "owner" ? petHref : "/service/tasks"} className="pet-switcher"><span className="pet-avatar">{mode === "owner" ? (current?.name?.slice(0, 1) ?? "宠") : "托"}</span><span><small>{mode === "owner" ? "当前宠物" : "当前身份"}</small><strong>{mode === "owner" ? (current?.name ?? "先建一只宠物") : "宠托师"}</strong></span><ChevronDown size={18} aria-hidden="true" /></Link>{mode === "owner" && pets.length > 1 && <span className="pet-count">{pets.length} 只</span>}<button className="icon-button" aria-label="切换身份" onClick={() => setRoleMenu((open) => !open)}><ArrowRightLeft size={18} /></button></header>{roleMenu && <div className="role-popover"><p className="muted">切换身份视图</p><button className="text-button" onClick={() => void switchMode("owner")}>主人</button><button className="text-button" onClick={() => void switchMode("sitter")}>宠托师</button></div>}<main className="page-content">{eyebrow && <p className="eyebrow">{eyebrow}</p>}{title && <h1>{title}</h1>}{children}</main><nav className={`bottom-nav ${mode}`} aria-label="主导航">{nav.map(({ href, label, icon: Icon }) => <Link key={label} href={href} className={pathname.startsWith(href) ? "nav-item active" : "nav-item"}><Icon size={20} strokeWidth={1.75} /><span>{label}</span></Link>)}</nav><button className="floating-cat" aria-label="打开我的" onClick={() => window.location.assign("/me")}><Cat size={22} /></button>{drawer && <div className="drawer-overlay" role="presentation" onClick={() => setDrawer(false)}><aside className="history-drawer" role="dialog" aria-label="历史记录" onClick={(event) => event.stopPropagation()}><div className="section-heading"><h2>{mode === "owner" ? "历史会话" : "已完成订单"}<button className="text-button" onClick={() => setDrawer(false)}>关闭</button></h2></div>{mode === "owner" ? (history.sessions?.length ? history.sessions.map((item) => <Link className="history-item" href={item.orderId ? `/orders/${item.orderId}` : `/assistant?conversationId=${item.id}`} key={item.id} onClick={() => setDrawer(false)}><strong>{item.orderId ? "照护订单对话" : "未下单会话"}</strong><span>{new Date(item.updatedAt).toLocaleString("zh-CN")}</span></Link>) : <p className="muted">还没有历史会话</p>) : (history.orders?.length ? history.orders.map((item) => <div className="history-item" key={item.id}><Link href={`/orders/${item.id}`} onClick={() => setDrawer(false)}><strong>{item.pet.name} · {item.serviceType === "CAT_HOME_VISIT" ? "猫咪上门照护" : item.serviceType}</strong><span>{new Date(item.updatedAt).toLocaleDateString("zh-CN")} · 验收状态：{item.reportsV13[0]?.status ?? item.status} · {item.priceCents === null ? "待结算" : `收入 ¥${(item.priceCents / 100).toFixed(2)}`}</span></Link>{item.reportsV13[0] && <Link className="text-link" href={`/orders/${item.id}#service-report`} onClick={() => setDrawer(false)}>查看报告</Link>}</div>) : <p className="muted">还没有已完成订单</p>)}</aside></div>}</div>;
}
