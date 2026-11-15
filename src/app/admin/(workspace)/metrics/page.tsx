import { AdminMetrics } from "@/components/providers/AdminMetrics";

export default function AdminMetricsPage() {
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">OPERATIONS OVERVIEW</p><h1>运营总览</h1><p className="admin-muted">从订单、审核、工单和售后队列进入具体管理；数字来自当前数据库。</p></div></div><AdminMetrics /></>;
}
