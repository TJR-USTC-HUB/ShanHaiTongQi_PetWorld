"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, HandHeart, UserRound, ChevronDown } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

type Pet = { id: string; name: string; species: string };
// V1.3 only exposes the trusted-care order line. Social and daily-care
// routes remain archived for data compatibility but have no navigation entry.
const nav = [{ href: "world", label: "世界", icon: Home }, { href: "/service", label: "服务", icon: HandHeart }, { href: "/me", label: "我的", icon: UserRound }];

export function PageShell({ children, title, eyebrow }: { children: ReactNode; title?: string; eyebrow?: string }) {
  const pathname = usePathname(); const [pets, setPets] = useState<Pet[]>([]); const [current, setCurrent] = useState<Pet | null>(null);
  useEffect(() => { fetch("/api/pets").then((r) => r.ok ? r.json() : null).then((body) => { const list = body?.data?.pets ?? []; setPets(list); setCurrent(list[0] ?? null); }).catch(() => undefined); }, []);
  const worldHref = current ? `/pet/${current.id}` : "/onboarding";
  return <div className="app-frame"><header className="topbar"><Link href={worldHref} className="pet-switcher"><span className="pet-avatar">{current?.name?.slice(0, 1) ?? "宠"}</span><span><small>当前宠物</small><strong>{current?.name ?? "先建一只宠物"}</strong></span><ChevronDown size={18} aria-hidden="true" /></Link>{pets.length > 1 && <div className="pet-count">{pets.length} 只</div>}</header><main className="page-content">{eyebrow && <p className="eyebrow">{eyebrow}</p>}{title && <h1>{title}</h1>}{children}</main><nav className="bottom-nav" aria-label="主导航">{nav.map(({ href, label, icon: Icon }) => { const target = href === "world" ? worldHref : href; const active = href === "world" ? pathname.startsWith("/pet/") : pathname.startsWith(href); return <Link key={label} href={target} className={active ? "nav-item active" : "nav-item"}><Icon size={20} strokeWidth={1.75} /><span>{label}</span></Link>; })}</nav></div>;
}
