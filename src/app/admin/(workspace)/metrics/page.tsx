import { AdminMetrics } from "@/components/providers/AdminMetrics";

export default function AdminMetricsPage() {
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">OPERATIONS</p><h1>岗位看板</h1><p className="admin-muted">订单、工具调用和异常的实时统计。</p></div></div><AdminMetrics /></>;
}
