"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { adminRequest } from "@/components/admin/client";

type StateCount = { status: string; count: number };
type Metrics = {
  toolCalls: number; successfulToolCalls: number; toolSuccessRate: number;
  issues: number; humanIssues: number; reports: number; completeReports: number;
  reportCompleteness: number; orders: number; modelRuns: number; degradedRuns: number;
  ruleFallbackRate: number; pendingReviews: number;
  orderStates: StateCount[]; complaintStates: StateCount[]; issueStates: StateCount[];
  providerStates: StateCount[]; serviceTypes?: StateCount[]; weeklyOrders: Array<{ day: string; count: number }>;
};
const orderLabels: Record<string, string> = {
  DRAFT: "草稿", NEEDS_INFO: "待补资料", PLAN_REVIEW: "待确认方案", PROVIDER_PENDING: "待服务方",
  CONFIRMED: "已确认", IN_PROGRESS: "服务中", SUBMITTED: "已提交", ACCEPTANCE_PENDING: "待验收",
  COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
};
const sum = (items: StateCount[], statuses: string[]) => items.filter((item) => statuses.includes(item.status)).reduce((total, item) => total + item.count, 0);

export function AdminMetrics() {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState("");
  const load = useCallback(async () => {
    try {
      const data = await adminRequest<{ metrics: Metrics }>("/api/admin/metrics");
      setMetrics(data.metrics);
      setUpdatedAt(new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }));
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "运营数据加载失败"); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15000); return () => window.clearInterval(timer); }, [load]);
  if (loading && !metrics) return <p className="admin-empty">正在读取运营数据…</p>;
  if (!metrics) return <section className="admin-panel"><p className="admin-alert error" role="alert">{error}</p><button className="admin-button" onClick={() => void load()}>重新加载</button></section>;

  const activeOrders = sum(metrics.orderStates, ["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"]);
  const openIssues = metrics.issues - sum(metrics.issueStates, ["RESOLVED"]);
  const openComplaints = metrics.complaintStates.reduce((total, item) => total + (item.status === "CLOSED" || item.status === "WITHDRAWN" ? 0 : item.count), 0);
  const maxDay = Math.max(1, ...metrics.weeklyOrders.map((item) => item.count));
  const maxState = Math.max(1, ...metrics.orderStates.map((item) => item.count));
  return <div className="admin-dashboard" data-testid="admin-metrics">
    <div className="admin-dashboard-meta"><span className="admin-badge trust">数据库实时统计</span><span>更新于 {updatedAt}</span><button className="admin-button" type="button" onClick={() => void load()}>刷新数据</button></div>
    {error && <p className="admin-alert error" role="alert">刷新失败：{error}，下方仍显示上次读取的数据。</p>}
    <div className="admin-dashboard-kpis">
      <Link href="/admin/orders" className="admin-dashboard-kpi"><span>全部订单</span><strong>{metrics.orders}</strong><small>查看订单与时间线 →</small></Link>
      <Link href="/admin/orders" className="admin-dashboard-kpi"><span>履约中及待验收</span><strong>{activeOrders}</strong><small>核对服务进度 →</small></Link>
      <Link href="/admin/reviews" className="admin-dashboard-kpi"><span>待审核申请</span><strong>{metrics.pendingReviews}</strong><small>进入人工审核 →</small></Link>
      <Link href="/admin/complaints?tab=issues" className="admin-dashboard-kpi"><span>未解决工单</span><strong>{openIssues}</strong><small>查看履约异常 →</small></Link>
      <Link href="/admin/complaints" className="admin-dashboard-kpi"><span>处理中投诉</span><strong>{openComplaints}</strong><small>进入售后队列 →</small></Link>
      <Link href="/admin/orders" className="admin-dashboard-kpi"><span>可回查报告</span><strong>{metrics.completeReports}</strong><small>按订单查看 →</small></Link>
    </div>
    <div className="admin-dashboard-columns">
      <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">ORDER TREND</p><h2>近 7 日新增订单</h2></div><span className="admin-badge">共 {metrics.weeklyOrders.reduce((total, item) => total + item.count, 0)} 单</span></div><div className="admin-trend" role="img" aria-label={`近 7 日订单：${metrics.weeklyOrders.map((item) => `${item.day} ${item.count} 单`).join("；")}`}>{metrics.weeklyOrders.map((item) => <div className="admin-trend-day" key={item.day}><strong>{item.count}</strong><div className="admin-trend-track"><span style={{ height: `${Math.max(4, item.count / maxDay * 100)}%` }} /></div><small>{item.day.slice(5)}</small></div>)}</div></section>
      <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">ORDER PIPELINE</p><h2>订单阶段分布</h2></div><Link className="admin-link-button" href="/admin/orders">全部订单 →</Link></div>{metrics.serviceTypes?.length ? <p className="admin-muted" data-testid="service-mix">服务类型：{metrics.serviceTypes.map((item) => `${({ PET_HOME_VISIT: "上门喂养照护", PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗" } as Record<string, string>)[item.status] ?? item.status} ${item.count}`).join(" · ")}</p> : null}<div className="admin-stage-list">{metrics.orderStates.length ? [...metrics.orderStates].sort((a, b) => b.count - a.count).map((item) => <div className="admin-stage-row" key={item.status}><span>{orderLabels[item.status] ?? item.status}</span><div className="admin-stage-track"><span style={{ width: `${item.count / maxState * 100}%` }} /></div><strong>{item.count}</strong></div>) : <p className="admin-empty">暂无订单。</p>}</div></section>
    </div>
    <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">TRUST OPERATIONS</p><h2>可信交付指标</h2></div></div><div className="admin-dashboard-rates"><div><strong>{(metrics.toolSuccessRate * 100).toFixed(1)}%</strong><span>工具调用成功率</span><small>{metrics.successfulToolCalls} / {metrics.toolCalls} 次</small></div><div><strong>{(metrics.reportCompleteness * 100).toFixed(1)}%</strong><span>报告完整率</span><small>{metrics.completeReports} / {metrics.reports} 份</small></div><div><strong>{(metrics.ruleFallbackRate * 100).toFixed(1)}%</strong><span>模型降级比例</span><small>{metrics.degradedRuns} 次降级</small></div><div><strong>{metrics.humanIssues}</strong><span>待人工复核</span><small>需要人工查看证据</small></div></div></section>
  </div>;
}
