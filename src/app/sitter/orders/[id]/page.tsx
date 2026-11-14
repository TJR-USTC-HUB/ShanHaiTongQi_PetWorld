import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { getProductOrder } from "@/server/orders/product-system";

export default async function SitterOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  const { id } = await params;
  if (!user) return <PageShell title="任务线"><Card><EmptyState title="请先登录" description="登录后查看任务线。" /></Card></PageShell>;
  try {
    const order = await getProductOrder(id, user.id);
    if (order.viewerRole !== "provider") throw new Error("forbidden");
    return <PageShell title="任务线" eyebrow="按订单状态查看当前工作"> <div className="stack"><Card><h2>{order.pet.name} · {order.pet.species}</h2><p className="muted">订单状态：{order.status}</p><Link className="text-link" href={`/sitter/tasks`}>返回任务列表</Link></Card><Card><h2>任务</h2>{order.visitsV13.flatMap((visit) => visit.tasks).length ? order.visitsV13.flatMap((visit) => visit.tasks).map((task) => <div className="history-item" key={task.id}><strong>{task.title}</strong><span>{task.code} · 待提交证据</span></div>) : <EmptyState title="任务尚未生成" description="服务方接单后会生成任务线。" />}</Card></div></PageShell>;
  } catch {
    return <PageShell title="任务线"><Card><EmptyState title="无法查看此订单" description="订单不存在或当前账号无权查看。" /></Card></PageShell>;
  }
}
