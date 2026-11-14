"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, EmptyState, ErrorState, LoadingState } from "@/components/ui";

type Event = { id: string; type: "care_entry" | "service_completed" | "activity_attended"; refType: string; refId: string; occurredAt: string; visibility: string };
const labels: Record<Event["type"], string> = { care_entry: "养护记录", service_completed: "服务完成", activity_attended: "活动参加" };
function sourceHref(id: string, event: Event) {
  if (event.type === "care_entry") return `/care?petId=${encodeURIComponent(id)}&recordId=${encodeURIComponent(event.refId)}`;
  if (event.type === "service_completed") return `/service?petId=${encodeURIComponent(id)}&recordId=${encodeURIComponent(event.refId)}`;
  return `/community?petId=${encodeURIComponent(id)}&activityId=${encodeURIComponent(event.refId)}`;
}

export function TimelineList({ id }: { id: string }) {
  const [events, setEvents] = useState<Event[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  useEffect(() => { let cancelled = false; fetch(`/api/pets/${id}/timeline`).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "时间线加载失败"); if (cancelled) return; const items = body.data.events as Event[]; setEvents(items); setStatus(items.length ? "ready" : "empty"); }).catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [id]);
  if (status === "loading") return <LoadingState title="正在加载生活时间线" />;
  if (status === "error") return <ErrorState title="时间线暂时打不开" />;
  if (status === "empty") return <EmptyState title="时间线还没有内容" description="养护、服务和活动确认后，会按时间顺序出现。" />;
  return <div className="stack">{events.map((event) => <Link key={event.id} href={sourceHref(id, event)}><Card><div className="section-heading"><h2>{labels[event.type]}</h2><span className="tag tag-soft">{new Date(event.occurredAt).toLocaleDateString("zh-CN")}</span></div><p className="muted">已确认的{labels[event.type]}，点击查看原记录。</p></Card></Link>)}</div>;
}
