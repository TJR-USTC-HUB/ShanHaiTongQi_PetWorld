"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Card, EmptyState, ErrorState, LoadingState, StatusCard } from "@/components/ui";
import { orderSourceLabels, orderStatusLabels } from "@/lib/status-labels";

type Tab = "ACTIVE" | "ACCEPTANCE_PENDING" | "COMPLETED" | "CANCELLED";
type OrderRow = { id: string; source: keyof typeof orderSourceLabels; status: keyof typeof orderStatusLabels; serviceType: string; district: string | null; priceCents: number | null; createdAt: string; updatedAt: string; pet: { id: string; name: string; species: string }; provider: { businessName: string | null; type: string } | null; visitsV13: Array<{ plannedStart: string | null; plannedEnd: string | null }>; reportsV13: Array<{ id: string; status: string }> };
type PageData = { orders: OrderRow[]; pagination: { page: number; pageSize: number; total: number; pageCount: number } };

const tabs: Array<{ value: Tab; label: string }> = [
  { value: "ACTIVE", label: "进行中" },
  { value: "ACCEPTANCE_PENDING", label: "待验收" },
  { value: "COMPLETED", label: "已完成" },
  { value: "CANCELLED", label: "已取消" },
];

function date(value: string | null | undefined) { return value ? new Date(value).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "时间待定"; }
function nextAction(order: OrderRow): { label: string; href: string } | null {
  if (order.status === "PROVIDER_PENDING") return { label: "选宠托师", href: `/service?orderId=${encodeURIComponent(order.id)}` };
  if (["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "CONFIRMED", "IN_PROGRESS", "SUBMITTED"].includes(order.status)) return { label: "查看进度", href: `/orders/${encodeURIComponent(order.id)}` };
  if (order.status === "ACCEPTANCE_PENDING") return { label: "去验收", href: `/orders/${encodeURIComponent(order.id)}#service-report` };
  if (["COMPLETED", "ARCHIVED"].includes(order.status)) return { label: "查看报告", href: `/orders/${encodeURIComponent(order.id)}#service-report` };
  return null;
}

export function OwnerOrders() {
  const [tab, setTab] = useState<Tab>("ACTIVE");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PageData>();
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError(""); setData(undefined);
    try {
      const response = await fetch(`/api/orders?status=${tab}&page=${page}&pageSize=8`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "订单加载失败");
      setData(body.data as PageData);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "订单加载失败"); }
  }, [page, tab]);
  useEffect(() => { void load(); }, [load]);
  function selectTab(next: Tab) { setTab(next); setPage(1); }
  if (error && !data) return <ErrorState title={error} />;
  if (!data) return <LoadingState title="正在加载订单" />;
  return <div className="stack" data-testid="owner-orders">
    <div className="orders-tabs" role="tablist" aria-label="订单状态筛选">{tabs.map((item) => <button key={item.value} role="tab" aria-selected={tab === item.value} className={`orders-tab${tab === item.value ? " active" : ""}`} onClick={() => selectTab(item.value)}>{item.label}</button>)}</div>
    {data.orders.length === 0 ? <EmptyState title="这里还没有订单" description="从对话确认一次宠物上门照护需求后，订单会显示在这里。" action={<Link className="ui-button ui-button-primary" href="/assistant">去对话</Link>} /> : <div className="stack">{data.orders.map((order) => { const action = nextAction(order); return <Card key={order.id} className="order-row"><div className="section-heading"><div><h2>{order.pet.name} · {order.pet.species}</h2><p className="muted">{date(order.visitsV13[0]?.plannedStart ?? order.createdAt)} · {orderSourceLabels[order.source]}</p></div><span className="tag tag-soft">{orderStatusLabels[order.status]}</span></div><p className="muted">宠物上门基础照护{order.district ? ` · ${order.district}` : ""}{order.priceCents !== null ? ` · ¥${(order.priceCents / 100).toFixed(2)}` : " · 报价待确认"}</p>{order.provider?.businessName && <p className="muted">宠托师：{order.provider.businessName}</p>}{action && <Link className="ui-button ui-button-secondary" href={action.href}>{action.label}</Link>}</Card>; })}</div>}
    {error && <StatusCard type="error" title="订单更新失败" description={error} action={<button className="ui-button ui-button-secondary" onClick={() => void load()}>重试</button>} />}
    {data.pagination.pageCount > 1 && <div className="pagination"><button className="ui-button ui-button-ghost" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>上一页</button><span className="muted">第 {page} / {data.pagination.pageCount} 页</span><button className="ui-button ui-button-ghost" disabled={page >= data.pagination.pageCount} onClick={() => setPage((value) => value + 1)}>下一页</button></div>}
  </div>;
}
