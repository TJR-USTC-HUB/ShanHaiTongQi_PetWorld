"use client";

import { AdminListControls, AdminSortHeader, listConfig, useAdminList, createdDateFields } from "./AdminListControls";
import { AdminPager } from "./AdminPager";
import { AdminRecordDialog } from "./AdminRecordDialog";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { displayDate, shortId } from "./client";
import "./admin-domain-lists.css";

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
const serviceLabels: Record<string, string> = { PET_HOME_VISIT: "上门喂养照护", CAT_HOME_VISIT: "上门喂养照护", PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗" };
function serviceLabel(value: string) { return serviceLabels[value] ?? "其他服务"; }
function sourceLabel(value: string) { return value === "PLATFORM_MATCHED" ? "平台撮合" : value === "MERCHANT_OWNED" ? "商家自有" : value; }
function statusLabel(value: string) { return statusLabels[value as OrderStatus] ?? value; }
function providerName(order: OrderSummary) { return order.provider?.businessName || order.sitter?.displayName || "尚未确定"; }

const config = listConfig({
  path: "/api/admin/orders", key: "orders", sorts: ["status", "createdAt", "updatedAt", "priceCents", "district"],
  fields: [
    { name: "q", label: "搜索订单或参与人", placeholder: "订单编号、主人或服务方" },
    { name: "status", label: "订单状态", options: statusLabels },
    { name: "serviceType", label: "服务类型", options: { PET_HOME_VISIT: serviceLabels.PET_HOME_VISIT, PET_GROOMING: serviceLabels.PET_GROOMING, DOG_WALKING: serviceLabels.DOG_WALKING } },
    { name: "source", label: "订单来源", options: { PLATFORM_MATCHED: "平台撮合", MERCHANT_OWNED: "商家自有" }, secondary: true },
    { name: "district", label: "服务区县", placeholder: "输入区县", secondary: true },
    ...createdDateFields,
  ],
});

export function AdminOrdersList({ canManage = false }: { canManage?: boolean }) {
  const list = useAdminList<OrderSummary>(config);
  const { items: orders, total, loading, page, setPage, error } = list;
  const router = useRouter();
  const [dialog, setDialog] = useState<{ recordId?: string; create?: boolean } | null>(null);
  function openRow(recordId: string) {
    router.push(list.detailHref(`/admin/orders/${encodeURIComponent(recordId)}`));
  }
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">订单查询</p><h1>订单查询</h1><p className="admin-muted">按订单编号回查状态、双方、工单和时间线。</p></div>{canManage ? <div className="admin-actions"><button type="button" className="admin-button primary" onClick={(event) => { event.stopPropagation(); setDialog({ create: true }); }}>新增订单</button></div> : <span className="admin-badge trust">只读</span>}</div>
    <section className="admin-panel"><div className="admin-panel-heading"><h2>订单列表</h2><span className="admin-muted">当前筛选 {total} 笔</span></div><AdminListControls list={list} />{error && <p role="alert" className="admin-alert error">{error}</p>}<div className="admin-table-wrap"><table className="admin-table"><thead><tr>
          <th>订单编号</th>
          <AdminSortHeader field="status" label="状态" list={list} />
          <th>服务</th>
          <th>来源</th>
          <th>主人</th>
          <th>服务方</th>
          <th>宠物</th>
          <th>工单 / 投诉</th>
          <AdminSortHeader field="createdAt" label="创建时间" list={list} />
          <AdminSortHeader field="updatedAt" label="更新时间" list={list} />
          <AdminSortHeader field="priceCents" label="订单金额" list={list} />
          <AdminSortHeader field="district" label="服务区县" list={list} />
          {canManage && <th scope="col" className="admin-actions-col">操作</th>}
        </tr></thead><tbody>
          {orders.map((order) => <tr key={order.id} tabIndex={0} onClick={() => openRow(order.id)} onKeyDown={(event) => { if (event.target !== event.currentTarget) return; if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openRow(order.id); } }}><td><Link href={list.detailHref(`/admin/orders/${encodeURIComponent(order.id)}`)} onClick={(event) => event.stopPropagation()}>{shortId(order.id)}</Link></td><td><span className="admin-badge brand">{statusLabel(order.status)}</span></td><td>{serviceLabel(order.serviceType)}</td><td>{sourceLabel(order.source)}</td><td>{order.owner.displayName}</td><td>{providerName(order)}</td><td>{order.pet.name}</td><td>{order._count.issuesV13} / {order._count.complaints}</td><td>{displayDate(order.createdAt)}</td><td>{displayDate(order.updatedAt)}</td><td>{order.priceCents == null ? "—" : `¥${(order.priceCents / 100).toFixed(2)}`}</td><td>{order.district || "—"}</td>{canManage && <td className="admin-actions-col" onClick={(event) => event.stopPropagation()}><div className="admin-row-actions"><button type="button" className="admin-link-button" onClick={(event) => { event.stopPropagation(); openRow(order.id); }}>详情</button><button type="button" className="admin-link-button" onClick={(event) => { event.stopPropagation(); setDialog({ recordId: order.id }); }}>编辑</button><button type="button" className="admin-link-button danger" onClick={(event) => { event.stopPropagation(); setDialog({ recordId: order.id }); }}>删除</button></div></td>}</tr>)}
        </tbody></table></div>
        {loading ? <p className="admin-empty" role="status">正在加载订单…</p> : !orders.length && !error && <p className="admin-empty">当前筛选下没有订单。</p>}<AdminPager total={total} page={page} onPageChange={setPage} pageSize={list.pageSize} onPageSizeChange={list.setPageSize} disabled={loading} /></section>
    {canManage && dialog && <AdminRecordDialog resource="orders" recordId={dialog.recordId} create={dialog.create} onClose={() => setDialog(null)} onChanged={list.refresh} />}
  </>;
}
