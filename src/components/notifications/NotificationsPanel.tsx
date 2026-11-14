"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, EmptyState, ErrorState, LoadingState, StatusCard } from "@/components/ui";

type Notice = { id: string; orderId: string | null; issueId: string | null; type: string; priority: string; message: string; readAt: string | null; createdAt: string };

export function NotificationsPanel() {
  const [items, setItems] = useState<Notice[]>([]); const [state, setState] = useState<"loading" | "ready" | "empty" | "error">("loading"); const [error, setError] = useState("");
  const load = async () => { setState("loading"); try { const response = await fetch("/api/notifications", { cache: "no-store" }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "通知加载失败"); const next = body.data.notifications as Notice[]; setItems(next); setState(next.length ? "ready" : "empty"); } catch (reason) { setError(reason instanceof Error ? reason.message : "通知加载失败"); setState("error"); } };
  useEffect(() => { void load(); }, []);
  const markRead = async (id: string) => { await fetch(`/api/notifications/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ read: true }) }); setItems((current) => current.map((item) => item.id === id ? { ...item, readAt: new Date().toISOString() } : item)); };
  if (state === "loading") return <LoadingState title="正在加载通知" />;
  if (state === "error") return <ErrorState title={error || "通知暂时打不开"} />;
  if (state === "empty") return <EmptyState title="暂无通知" description="需要补证或订单状态变化时，通知会出现在这里。" />;
  return <div className="stack">{error && <StatusCard type="error" title="操作没有完成" description={error} />}<Card><h2>站内通知</h2><div className="stack" style={{ marginTop: 12 }}>{items.map((item) => <div className={`history-item${item.readAt ? "" : " notification-unread"}`} key={item.id}><div><strong>{item.priority === "HIGH" ? "需要尽快处理" : "订单提醒"}</strong><span>{item.message}</span><small className="muted">{new Date(item.createdAt).toLocaleString("zh-CN")}</small></div>{item.orderId && <Link className="text-link" href={`/orders/${item.orderId}`} onClick={() => void markRead(item.id)}>查看订单</Link>}{!item.orderId && !item.readAt && <button className="text-button" onClick={() => void markRead(item.id)}>标为已读</button>}</div>)}</div></Card></div>;
}
