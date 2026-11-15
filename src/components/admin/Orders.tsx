"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";

type OrderStatus = "DRAFT" | "NEEDS_INFO" | "PLAN_REVIEW" | "PROVIDER_PENDING" | "CONFIRMED" | "IN_PROGRESS" | "SUBMITTED" | "ACCEPTANCE_PENDING" | "COMPLETED" | "ARCHIVED" | "CANCELLED";
type OrderSummary = {
  id: string; source: string; status: OrderStatus; serviceType: string; district: string | null;
  priceCents: number | null; createdAt: string; updatedAt: string;
  owner: { id: string; displayName: string };
  sitter: { id: string; displayName: string } | null;
  provider: { id: string; businessName: string | null; type: string } | null;
  pet: { id: string; name: string; species: string };
  _count: { eventsV13: number; issuesV13: number; complaints: number };
};
type Timeline = {
  id: string; status: string;
  eventsV13: Array<{ id: string; eventType: string; actorId: string | null; traceId: string; createdAt: string }>;
  issuesV13: Array<{ id: string; type: string; status: string; reason: string; createdAt: string }>;
  notificationsV13: Array<{ id: string; type: string; priority: string; message: string; createdAt: string }>;
  agentRuns?: Array<{ id: string; stage: string; status: string; modelMode: string; createdAt: string }>;
};
const statusLabels: Record<OrderStatus, string> = {
  DRAFT: "草稿", NEEDS_INFO: "待补资料", PLAN_REVIEW: "待确认方案", PROVIDER_PENDING: "待服务方接单",
  CONFIRMED: "已确认", IN_PROGRESS: "服务中", SUBMITTED: "已提交", ACCEPTANCE_PENDING: "待主人验收",
  COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
};
const orderStatuses = Object.keys(statusLabels) as OrderStatus[];
function sourceLabel(value: string) { return value === "PLATFORM_MATCHED" ? "平台撮合" : value === "MERCHANT_OWNED" ? "商家自有" : value; }
function statusLabel(value: string) { return statusLabels[value as OrderStatus] ?? value; }
function providerName(order: OrderSummary) { return order.provider?.businessName || order.sitter?.displayName || "尚未确定"; }

export function AdminOrdersList() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ q: query, page: String(page) });
      if (status) params.set("status", status);
      const data = await adminRequest<{ orders: OrderSummary[]; total: number; pageSize: number }>(`/api/admin/orders?${params}`);
      setOrders(data.orders); setTotal(data.total); setPageSize(data.pageSize);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "订单列表加载失败"); }
    finally { setLoading(false); }
  }, [query, status, page]);
  useEffect(() => { void load(); }, [load]);
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">ORDER LOOKUP</p><h1>订单查询</h1><p className="admin-muted">按同一 Order ID 回查状态、双方、工单和时间线。</p></div><span className="admin-badge trust">只读</span></div>
    <section className="admin-panel"><div className="admin-panel-heading"><h2>订单列表</h2><span className="admin-muted">当前筛选 {total} 笔</span></div><form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); setPage(1); }}><select aria-label="订单状态" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">全部状态</option>{orderStatuses.map((value) => <option value={value} key={value}>{statusLabels[value]}</option>)}</select><input aria-label="搜索订单或参与人" placeholder="搜索 Order ID、主人或服务方" value={search} onChange={(event) => setSearch(event.target.value)} /><button className="admin-button" type="submit">搜索</button><button className="admin-button" type="button" onClick={() => void load()}>刷新</button></form>{error && <p role="alert" className="admin-alert error">{error}</p>}{loading ? <p className="admin-empty">正在加载订单…</p> : orders.length ? <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Order ID</th><th>状态</th><th>来源</th><th>主人</th><th>服务方</th><th>宠物</th><th>工单 / 投诉</th><th>创建时间</th></tr></thead><tbody>{orders.map((order) => <tr key={order.id}><td><Link href={`/admin/orders/${encodeURIComponent(order.id)}`}>{shortId(order.id)}</Link></td><td><span className="admin-badge brand">{statusLabel(order.status)}</span></td><td>{sourceLabel(order.source)}</td><td>{order.owner.displayName}</td><td>{providerName(order)}</td><td>{order.pet.name}</td><td>{order._count.issuesV13} / {order._count.complaints}</td><td>{displayDate(order.createdAt)}</td></tr>)}</tbody></table></div> : <p className="admin-empty">当前筛选下没有订单。</p>}<div className="admin-actions" style={{ justifyContent: "flex-end", marginTop: 14 }}><button className="admin-button" type="button" disabled={loading || page <= 1} onClick={() => setPage((current) => current - 1)}>上一页</button><span>第 {page} 页</span><button className="admin-button" type="button" disabled={loading || page * pageSize >= total} onClick={() => setPage((current) => current + 1)}>下一页</button></div></section>
  </>;
}

export function AdminOrderDetail({ id, demoAdmin = false }: { id: string; demoAdmin?: boolean }) {
  const [order, setOrder] = useState<OrderSummary | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [orderData, timelineData] = await Promise.all([
        adminRequest<{ order: OrderSummary }>(`/api/admin/orders/${encodeURIComponent(id)}`),
        adminRequest<{ timeline: Timeline }>(`/api/admin/orders/${encodeURIComponent(id)}/timeline`),
      ]);
      setOrder(orderData.order); setTimeline(timelineData.timeline);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "订单详情加载失败"); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  return <><div className="admin-page-heading"><div><Link className="admin-link-button" href="/admin/orders">← 返回订单列表</Link><p className="admin-eyebrow">ORDER TIMELINE</p><h1>订单详情</h1><p className="admin-muted">Order ID：<span className="admin-order-id">{id}</span></p></div>{order && <span className="admin-badge brand">{statusLabel(order.status)}</span>}</div>{error && <p role="alert" className="admin-alert error">{error} <button className="admin-link-button" onClick={() => void load()}>重试</button></p>}{loading && !order ? <p className="admin-empty">正在加载订单…</p> : order && timeline ? <div className="admin-workspace-grid"><div><section className="admin-panel"><h2>订单概览</h2><dl className="admin-kv" style={{ marginTop: 15 }}><dt>Order ID</dt><dd className="admin-order-id">{order.id}</dd><dt>状态</dt><dd>{statusLabel(order.status)}</dd><dt>来源</dt><dd>{sourceLabel(order.source)}</dd><dt>服务类型</dt><dd>{order.serviceType === "CAT_HOME_VISIT" || order.serviceType === "PET_HOME_VISIT" ? "宠物上门基础照护" : order.serviceType}</dd><dt>服务区域</dt><dd>{order.district || "未选择"}</dd><dt>主人</dt><dd>{order.owner.displayName}（{shortId(order.owner.id)}）</dd><dt>服务方</dt><dd>{providerName(order)}{order.sitter ? `（${shortId(order.sitter.id)}）` : ""}</dd><dt>宠物</dt><dd>{order.pet.name} · {order.pet.species}</dd><dt>服务报价</dt><dd>{order.priceCents == null ? "待确认" : `¥${(order.priceCents / 100).toFixed(2)}`}</dd><dt>创建时间</dt><dd>{displayDate(order.createdAt)}</dd></dl><p className="admin-muted" style={{ marginTop: 15 }}>详细地址、电话和门禁信息不在此页展示。</p></section>{demoAdmin && <DemoOrderStatusPanel id={id} />}<section className="admin-panel"><h2>关联记录</h2><div className="admin-stats" style={{ marginTop: 15 }}><div className="admin-stat"><small>订单事件</small><strong>{order._count.eventsV13}</strong></div><div className="admin-stat"><small>工单</small><strong>{order._count.issuesV13}</strong></div><div className="admin-stat"><small>投诉</small><strong>{order._count.complaints}</strong></div></div><div className="admin-actions"><Link className="admin-button" href={`/admin/complaints?q=${encodeURIComponent(order.id)}`}>到售后查找此订单</Link><Link className="admin-button" href={`/admin/complaints?tab=issues&q=${encodeURIComponent(order.id)}`}>到履约异常查找</Link></div></section></div><section className="admin-panel"><div className="admin-panel-heading"><h2>事件时间线</h2><button className="admin-button" onClick={() => void load()} disabled={loading}>刷新</button></div>{timeline.eventsV13.length ? <div className="admin-timeline">{timeline.eventsV13.map((event) => <div className="admin-timeline-item" key={event.id}><strong>{event.eventType}</strong><small>{displayDate(event.createdAt)} · trace_id {event.traceId}</small></div>)}</div> : <p className="admin-empty">暂无订单事件。</p>}<div className="admin-section" style={{ marginTop: 18 }}><h3>工单记录</h3>{timeline.issuesV13.length ? timeline.issuesV13.map((issue) => <div className="admin-list-item" key={issue.id}><strong>{issue.type} · {issue.status}</strong><small>{issue.reason}</small></div>) : <p className="admin-muted">暂无工单。</p>}</div></section></div> : null}</>;
}

function DemoOrderStatusPanel({ id }: { id: string }) {
  const [saved, setSaved] = useState<string>("ACTUAL");
  const [selected, setSelected] = useState<string>("ACTUAL");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<{ status: string; key: string } | null>(null);
  useEffect(() => {
    void adminRequest<{ status: string; updatedAt: string | null }>(`/api/admin/orders/${encodeURIComponent(id)}/demo-status`)
      .then((data) => { setSaved(data.status); setSelected(data.status); setUpdatedAt(data.updatedAt); })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "演示状态加载失败"));
  }, [id]);
  async function save() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (pending.current?.status !== selected) pending.current = { status: selected, key: crypto.randomUUID() };
      const data = await adminRequest<{ status: string; updatedAt: string }>(`/api/admin/orders/${encodeURIComponent(id)}/demo-status`,
        writeRequest({ status: selected, idempotencyKey: pending.current.key }));
      pending.current = null; setSaved(data.status); setUpdatedAt(data.updatedAt);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "演示状态保存失败"); }
    finally { setBusy(false); }
  }
  return <section className="admin-panel"><h2>路演订单管理</h2>
    <p className="admin-muted" style={{ marginTop: 10 }}>这里单独记录模拟进度。真实订单状态和双方确认不受影响。</p>
    <p className="admin-alert" role="status" style={{ marginTop: 12 }}>当前演示状态：{saved === "ACTUAL" ? "跟随真实状态" : statusLabel(saved)}{updatedAt ? ` · ${displayDate(updatedAt)}` : ""}</p>
    <label className="admin-field" style={{ marginTop: 12 }}>选择演示状态<select value={selected} disabled={busy} onChange={(event) => setSelected(event.target.value)}><option value="ACTUAL">跟随真实状态</option>{orderStatuses.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}</select></label>
    <div className="admin-actions" style={{ marginTop: 12 }}><button className="admin-button primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? "正在记录" : "记录演示状态"}</button></div>
    {error && <p className="admin-alert error" role="alert">{error}</p>}
  </section>;
}
