"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { adminRequest, displayDate, shortId } from "./client";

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
const statusLabels: Record<OrderStatus, string> = {
  DRAFT: "草稿", NEEDS_INFO: "待补资料", PLAN_REVIEW: "待确认方案", PROVIDER_PENDING: "待服务方接单",
  CONFIRMED: "已确认", IN_PROGRESS: "服务中", SUBMITTED: "已提交", ACCEPTANCE_PENDING: "待主人验收",
  COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
};
const orderStatuses = Object.keys(statusLabels) as OrderStatus[];
const serviceLabels: Record<string, string> = { PET_HOME_VISIT: "上门喂养照护", CAT_HOME_VISIT: "上门喂养照护", PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗" };
function serviceLabel(value: string) { return serviceLabels[value] ?? "其他服务"; }
function sourceLabel(value: string) { return value === "PLATFORM_MATCHED" ? "平台撮合" : value === "MERCHANT_OWNED" ? "商家自有" : value; }
function statusLabel(value: string) { return statusLabels[value as OrderStatus] ?? value; }
function providerName(order: OrderSummary) { return order.provider?.businessName || order.sitter?.displayName || "尚未确定"; }

export function AdminOrdersList() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [serviceType, setServiceType] = useState("");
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
      if (serviceType) params.set("serviceType", serviceType);
      const data = await adminRequest<{ orders: OrderSummary[]; total: number; pageSize: number }>(`/api/admin/orders?${params}`);
      setOrders(data.orders); setTotal(data.total); setPageSize(data.pageSize);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "订单列表加载失败"); }
    finally { setLoading(false); }
  }, [query, status, serviceType, page]);
  useEffect(() => { void load(); }, [load]);
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">订单查询</p><h1>订单查询</h1><p className="admin-muted">按订单编号回查状态、双方、工单和时间线。</p></div><span className="admin-badge trust">只读</span></div>
    <section className="admin-panel"><div className="admin-panel-heading"><h2>订单列表</h2><span className="admin-muted">当前筛选 {total} 笔</span></div><form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); setPage(1); }}><select aria-label="订单状态" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">全部状态</option>{orderStatuses.map((value) => <option value={value} key={value}>{statusLabels[value]}</option>)}</select><select aria-label="服务类型" value={serviceType} onChange={(event) => { setServiceType(event.target.value); setPage(1); }}><option value="">全部服务</option><option value="PET_HOME_VISIT">上门喂养照护</option><option value="PET_GROOMING">洗护美容</option><option value="DOG_WALKING">遛狗</option></select><input aria-label="搜索订单或参与人" placeholder="搜索订单编号、主人或服务方" value={search} onChange={(event) => setSearch(event.target.value)} /><button className="admin-button" type="submit">搜索</button><button className="admin-button" type="button" onClick={() => void load()}>刷新</button></form>{error && <p role="alert" className="admin-alert error">{error}</p>}{loading ? <p className="admin-empty">正在加载订单…</p> : orders.length ? <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>订单编号</th><th>状态</th><th>服务</th><th>来源</th><th>主人</th><th>服务方</th><th>宠物</th><th>工单 / 投诉</th><th>创建时间</th></tr></thead><tbody>{orders.map((order) => <tr key={order.id}><td><Link href={`/admin/orders/${encodeURIComponent(order.id)}`}>{shortId(order.id)}</Link></td><td><span className="admin-badge brand">{statusLabel(order.status)}</span></td><td>{serviceLabel(order.serviceType)}</td><td>{sourceLabel(order.source)}</td><td>{order.owner.displayName}</td><td>{providerName(order)}</td><td>{order.pet.name}</td><td>{order._count.issuesV13} / {order._count.complaints}</td><td>{displayDate(order.createdAt)}</td></tr>)}</tbody></table></div> : <p className="admin-empty">当前筛选下没有订单。</p>}<div className="admin-actions" style={{ justifyContent: "flex-end", marginTop: 14 }}><button className="admin-button" type="button" disabled={loading || page <= 1} onClick={() => setPage((current) => current - 1)}>上一页</button><span>第 {page} 页</span><button className="admin-button" type="button" disabled={loading || page * pageSize >= total} onClick={() => setPage((current) => current + 1)}>下一页</button></div></section>
  </>;
}
