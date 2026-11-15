import { AdminUsage } from "@/components/admin/AdminUsage";

export default function AdminUsagePage() {
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">AI 用量与成本</p><h1>AI 用量与成本</h1><p className="admin-muted">小栖背后的模型调用：token、估算成本，以及按订单的投入产出估算。数字来自当前数据库（含测试和演示数据）。</p></div></div><AdminUsage /></>;
}
