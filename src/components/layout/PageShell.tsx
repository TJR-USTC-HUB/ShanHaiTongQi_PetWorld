"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Home, HandHeart, MessageCircle, PawPrint, UserRound, Menu, ArrowRightLeft, Cat, Bell } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, StatusCard } from "@/components/ui";
import { loginHref } from "@/lib/auth-navigation";
import { orderStatusLabels, reportStatusLabels } from "@/lib/status-labels";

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
type LoadStatus = "loading" | "ready" | "error";

// The current workspace pages require a live login session.

export function PageShell({ children, title, eyebrow }: { children: ReactNode; title?: string; eyebrow?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mode, setMode] = useState<ViewMode>("owner");
  const [drawer, setDrawer] = useState(false);
  const [roleMenu, setRoleMenu] = useState(false);
  const [roleError, setRoleError] = useState("");
  const [modeStatus, setModeStatus] = useState<LoadStatus>("loading");
  const [signedIn, setSignedIn] = useState(false);
  const [modeError, setModeError] = useState("");
  const [switchingMode, setSwitchingMode] = useState(false);
  const [history, setHistory] = useState<History>({});
  const [historyStatus, setHistoryStatus] = useState<LoadStatus>("loading");
  const [historyError, setHistoryError] = useState("");
  const historyRead = useRef(0);
  const sessionRead = useRef(0);

  const goToLogin = useCallback(() => {
    window.location.replace(loginHref(`${window.location.pathname}${window.location.search}${window.location.hash}`));
  }, []);

  const loadHistory = useCallback(async (nextMode: ViewMode) => {
    const read = ++historyRead.current;
    setHistoryStatus("loading"); setHistoryError("");
    try {
      const response = await fetch(`/api/me/history?mode=${nextMode}`, { cache: "no-store" });
      if (read !== historyRead.current) return;
      if (response.status === 401) { goToLogin(); return; }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "历史记录暂时打不开");
      if (!body.data || !Array.isArray(nextMode === "owner" ? body.data.sessions : body.data.orders)) throw new Error("历史记录暂时打不开，请重试");
      if (read !== historyRead.current) return;
      setHistory(body.data as History); setHistoryStatus("ready");
    } catch (reason) {
      if (read !== historyRead.current) return;
      setHistoryError(reason instanceof Error ? reason.message : "网络异常，请重试");
      setHistoryStatus("error");
    }
  }, [goToLogin]);

  const loadSession = useCallback(async () => {
    const read = ++sessionRead.current;
    setModeStatus("loading"); setModeError("");
    try {
      const response = await fetch("/api/auth/view-mode", { cache: "no-store" });
      if (read !== sessionRead.current) return;
      if (response.status === 401) {
        setSignedIn(false); setHistory({});
        goToLogin(); return;
      }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "身份暂时读取失败");
      if (body.data?.mode !== "owner" && body.data?.mode !== "sitter") throw new Error("身份暂时读取失败，请重试");
      if (read !== sessionRead.current) return;
      setSignedIn(true); setMode(body.data.mode); setModeStatus("ready");
    } catch (reason) {
      if (read !== sessionRead.current) return;
      setModeError(reason instanceof Error ? reason.message : "网络异常，请重试");
      setModeStatus("error");
    }
  }, [goToLogin]);

  useEffect(() => {
    const reads = { session: sessionRead, history: historyRead };
    void loadSession();
    return () => { ++reads.session.current; ++reads.history.current; };
  }, [pathname, loadSession]);

  const switchMode = async (next: ViewMode) => {
    if (modeStatus !== "ready" || switchingMode) return;
    setSwitchingMode(true); setRoleError("");
    try {
      const response = await fetch("/api/auth/view-mode", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next }) });
      if (response.status === 401) { goToLogin(); return; }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "暂时无法切换身份");
      setRoleMenu(false);
      if (body.data?.registrationRequired) {
        window.location.assign("/sitter/me");
        return;
      }
      ++historyRead.current;
      setHistory({}); setHistoryStatus("loading");
      setMode(next);
      window.location.assign(next === "owner" ? "/assistant" : "/sitter/tasks");
    } catch (reason) { setRoleError(reason instanceof Error ? reason.message : "网络异常，身份没有切换"); }
    finally { setSwitchingMode(false); }
  };

  const nav = mode === "owner" ? ownerNav : sitterNav;
  const interactiveReady = modeStatus === "ready";
  const openHistory = () => {
    if (!interactiveReady) return;
    if (!signedIn) { goToLogin(); return; }
    setDrawer(true); void loadHistory(mode);
  };

  return <div className="app-frame">
    <header className="topbar" aria-busy={!interactiveReady} data-session-state={interactiveReady ? signedIn ? "authenticated" : "anonymous" : modeStatus}>
      <button className="icon-button" aria-label="历史会话" disabled={!interactiveReady || switchingMode} onClick={openHistory}><Menu size={20} /></button>
      <div className="shell-identity"><strong>{mode === "owner" ? "小栖 · 照护管家" : "宠托师工作台"}</strong><small>{modeStatus === "loading" ? "正在读取登录状态" : mode === "owner" ? "从一段对话开始" : "只显示分配给当前账号的订单"}</small></div>
      <div className="topbar-actions">
        {interactiveReady && signedIn && <Link className="icon-button" aria-label="通知" href="/notifications"><Bell size={18} /></Link>}
        <button className="icon-button" aria-label="切换身份" disabled={!interactiveReady || switchingMode} onClick={() => { if (!interactiveReady) return; if (!signedIn) { goToLogin(); return; } setRoleError(""); setRoleMenu((open) => !open); }}><ArrowRightLeft size={18} /></button>
      </div>
    </header>
    {roleMenu && <div className="role-popover"><p className="muted">切换身份视图</p><button className="text-button" disabled={switchingMode} onClick={() => void switchMode("owner")}>主人</button><button className="text-button" disabled={switchingMode} onClick={() => void switchMode("sitter")}>宠托师</button>{roleError && <p className="role-error" role="alert">{roleError}</p>}</div>}
    <main className={`page-content${pathname === "/assistant" ? " conversation-page" : ""}`}>
      {modeStatus === "error" && <StatusCard type="error" title="登录状态暂时读取失败" description={modeError} action={<Button variant="secondary" onClick={() => void loadSession()}>重试读取身份</Button>} />}
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}{title && <h1>{title}</h1>}{children}
    </main>
    <nav className={`bottom-nav ${mode}`} aria-label="主导航">{nav.map(({ href, label, icon: Icon }) => <Link key={label} href={href} className={pathname.startsWith(href) ? "nav-item active" : "nav-item"}><Icon size={20} strokeWidth={1.75} /><span>{label}</span></Link>)}</nav>
    <button className={`floating-cat${pathname.startsWith("/assistant") ? " assistant-cat" : ""}`} aria-label="打开我的" disabled={!interactiveReady || switchingMode} onClick={() => { if (interactiveReady) router.push(mode === "owner" ? "/me" : "/sitter/me"); }}><Cat size={22} /></button>
    {drawer && <div className="drawer-overlay" role="presentation" onClick={() => setDrawer(false)}><aside className="history-drawer" role="dialog" aria-label="历史记录" onClick={(event) => event.stopPropagation()}>
      <div className="section-heading"><h2>{mode === "owner" ? "历史会话" : "已完成订单"}</h2><button className="text-button" onClick={() => setDrawer(false)}>关闭</button></div>
      {historyStatus === "loading" ? <p className="muted" role="status">正在读取历史记录</p> : historyStatus === "error" ? <StatusCard type="error" title="历史记录暂时打不开" description={historyError} action={<Button variant="secondary" onClick={() => void loadHistory(mode)}>重试历史记录</Button>} /> : mode === "owner" ? (history.sessions?.length ? history.sessions.map((item) => <div className="history-item" key={item.id}><Link href={`/assistant?conversationId=${encodeURIComponent(item.id)}`} onClick={() => setDrawer(false)}><strong>{item.orderId ? "照护订单对话" : "未下单会话"}</strong><span>{new Date(item.updatedAt).toLocaleString("zh-CN")}</span></Link>{item.orderId && <Link className="text-link" href={`/orders/${encodeURIComponent(item.orderId)}`} onClick={() => setDrawer(false)}>查看对应订单</Link>}</div>) : <p className="muted">还没有历史会话</p>) : (history.orders?.length ? history.orders.map((item) => <div className="history-item" key={item.id}><Link href={`/sitter/orders/${encodeURIComponent(item.id)}`} onClick={() => setDrawer(false)}><strong>{item.pet.name} · {item.serviceType === "CAT_HOME_VISIT" || item.serviceType === "PET_HOME_VISIT" ? "宠物上门照护" : item.serviceType}</strong><span>{new Date(item.updatedAt).toLocaleDateString("zh-CN")} · 验收状态：{reportStatusLabels[(item.reportsV13[0]?.status ?? "") as keyof typeof reportStatusLabels] ?? orderStatusLabels[item.status as keyof typeof orderStatusLabels] ?? item.status} · {item.priceCents === null ? "待结算" : `模拟收入 ¥${(item.priceCents / 100).toFixed(2)}`}</span></Link>{item.reportsV13[0] && <Link className="text-link" href={`/sitter/orders/${encodeURIComponent(item.id)}#service-report`} onClick={() => setDrawer(false)}>查看报告</Link>}</div>) : <p className="muted">还没有已完成订单</p>)}
    </aside></div>}
  </div>;
}
