"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, EmptyState, LoadingState } from "@/components/ui";

type Pet = { id: string; name: string; species: string; birthApprox?: string | null; profile?: Record<string, unknown> };
export function PetHome({ id }: { id: string }) {
  const [pet, setPet] = useState<Pet | null>(null); const [loading, setLoading] = useState(true);
  useEffect(() => { fetch(`/api/pets/${id}`).then((r) => r.json()).then((body) => setPet(body.data?.pet ?? null)).finally(() => setLoading(false)); }, [id]);
  if (loading) return <LoadingState title="正在打开宠物世界" />;
  if (!pet) return <EmptyState title="没有找到这只宠物" description="请回到首页重新选择。" action={<Link className="text-link" href="/onboarding">建立宠物档案</Link>} />;
  return <div className="stack"><Card className="hero-card"><div className="hero-avatar">{pet.name.slice(0, 1)}</div><div><h2>{pet.name}</h2><p>{pet.species}{pet.birthApprox ? ` · ${pet.birthApprox}` : ""}</p></div></Card><Card><div className="section-heading"><h2>今天</h2><span className="tag tag-soft">生活空间</span></div><p className="muted">还没有今天的记录，给 {pet.name} 记下第一笔吧。</p><div className="quick-actions"><Link className="action-card" href="/care"><strong>记一笔</strong><span>记录饮食或体重</span></Link><Link className="action-card" href="/service"><strong>去服务</strong><span>找靠谱的照护者</span></Link><Link className="action-card" href="/assistant"><strong>问 AI</strong><span>根据档案聊一聊</span></Link></div></Card><Card><div className="section-heading"><h2>最近事件</h2><Link className="text-link" href={`/pet/${pet.id}/timeline`}>查看全部</Link></div><EmptyState title="时间线还很安静" description="确认的养护、服务和活动会回到这里。" /></Card></div>;
}
