"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, EmptyState, ErrorState, LoadingState } from "@/components/ui";

type Pet = { id: string; name: string; species: string; birthApprox?: string | null; profile?: Record<string, unknown> };
type PetEvent = { id: string; type: "care_entry" | "service_completed" | "activity_attended"; refId: string; occurredAt: string };
const eventLabels: Record<PetEvent["type"], string> = { care_entry: "养护记录", service_completed: "服务完成", activity_attended: "活动参加" };

export function PetHome({ id }: { id: string }) {
  const router = useRouter();
  const [pet, setPet] = useState<Pet | null>(null); const [pets, setPets] = useState<Pet[]>([]); const [events, setEvents] = useState<PetEvent[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState(false);
  useEffect(() => { let cancelled = false; setLoading(true); setError(false); Promise.all([fetch(`/api/pets/${id}`), fetch(`/api/pets/${id}/timeline`), fetch("/api/pets")]).then(async ([petResponse, timelineResponse, petsResponse]) => { const petBody = await petResponse.json(); const timelineBody = await timelineResponse.json(); const petsBody = await petsResponse.json(); if (!petResponse.ok || !timelineResponse.ok || !petsResponse.ok) throw new Error("加载失败"); if (!cancelled) { setPet(petBody.data?.pet ?? null); setEvents(timelineBody.data?.events ?? []); setPets(petsBody.data?.pets ?? []); } }).catch(() => { if (!cancelled) setError(true); }).finally(() => { if (!cancelled) setLoading(false); }); return () => { cancelled = true; }; }, [id]);
  if (loading) return <LoadingState title="正在打开宠物世界" />;
  if (error) return <ErrorState title="宠物世界暂时打不开" />;
  if (!pet) return <EmptyState title="没有找到这只宠物" description="请回到首页重新选择。" action={<Link className="text-link" href="/onboarding">建立宠物档案</Link>} />;
  return <div className="stack"><Card><label className="form-label" htmlFor="pet-switcher">当前宠物<select id="pet-switcher" className="ui-input" value={id} onChange={(event) => router.push(`/pet/${event.target.value}`)}>{pets.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.species}</option>)}</select></label></Card><Card className="hero-card"><div className="hero-avatar">{pet.name.slice(0, 1)}</div><div><h2>{pet.name}</h2><p>{pet.species}{pet.birthApprox ? ` · ${pet.birthApprox}` : ""}</p></div><Link className="text-link" href={`/pet/${pet.id}/profile`}>编辑档案</Link></Card><Card><div className="section-heading"><h2>今日提醒</h2><span className="tag tag-soft">养护功能准备中</span></div><EmptyState title="今天还没有提醒" description="提醒和快速养护记录会在 F2 接入。" /><div className="quick-actions"><Link className="action-card" href={`/care?petId=${encodeURIComponent(id)}`}><strong>去养护</strong><span>记录今天的照护</span></Link><Link className="action-card" href={`/service?petId=${encodeURIComponent(id)}`}><strong>找照护</strong><span>为它找可信照护</span></Link><Link className="action-card" href={`/community?petId=${encodeURIComponent(id)}`}><strong>去宠友</strong><span>看看同城伙伴</span></Link></div></Card><Card><div className="section-heading"><h2>最近事件</h2><Link className="text-link" href={`/pet/${pet.id}/timeline`}>查看全部</Link></div>{events.length ? <div className="stack" style={{ marginTop: 12 }}>{events.slice(0, 3).map((event) => <Link key={event.id} href={`/pet/${id}/timeline`}><div><strong>{eventLabels[event.type]}</strong><p className="muted">{new Date(event.occurredAt).toLocaleDateString("zh-CN")} · 已确认</p></div></Link>)}</div> : <EmptyState title="时间线还很安静" description="确认的养护、服务和活动会回到这里。" />}</Card></div>;
}
