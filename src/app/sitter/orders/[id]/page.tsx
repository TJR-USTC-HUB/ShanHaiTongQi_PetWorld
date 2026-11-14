import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { SitterTaskLine, type SitterOrderView } from "@/components/orders/SitterTaskLine";
import { getCurrentUser } from "@/server/auth/session";
import { getProductOrder } from "@/server/orders/product-system";

export default async function SitterOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  const { id } = await params;
  if (!user) return <PageShell title="任务线"><Card><EmptyState title="请先登录" description="登录后查看任务线。" /></Card></PageShell>;
  try {
    const order = await getProductOrder(id, user.id);
    if (order.viewerRole !== "provider") throw new Error("forbidden");
    return <PageShell title="任务线" eyebrow="当前订单的真实状态和核验结果"><SitterTaskLine initialOrder={order as unknown as SitterOrderView} /></PageShell>;
  } catch {
    return <PageShell title="任务线"><Card><EmptyState title="无法查看此订单" description="订单不存在或当前账号无权查看。" /></Card></PageShell>;
  }
}
