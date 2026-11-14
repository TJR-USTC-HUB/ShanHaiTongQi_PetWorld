import Link from "next/link";
import { redirect } from "next/navigation";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";

export default async function HomePage() {
  if (!await getCurrentUser()) redirect("/login");
  return <PageShell title="今天，先照顾好它" eyebrow="从一段对话开始"><div className="stack"><Card className="hero-card"><div className="hero-avatar">栖</div><div><h2>小栖管家</h2><p>把需求说给我听，重要内容会逐项请你确认。</p></div></Card><Card><h2>准备好发起一次照护吗？</h2><p className="muted">AI 只整理草稿，宠物档案、需求和协议都由你确认后才保存。</p><Link className="ui-button ui-button-primary" style={{ marginTop: 16 }} href="/assistant">和小栖聊聊</Link></Card><Card><EmptyState title="还没有进行中的订单" description="确认需求和协议后，服务进度会显示在这里。" action={<Link className="text-link" href="/service">查看服务目录</Link>} /></Card></div></PageShell>;
}
