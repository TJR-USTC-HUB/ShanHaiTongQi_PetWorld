import { PageShell } from "@/components/layout/PageShell";
import { OrderProgress } from "@/components/orders/OrderProgress";
import { OrderReportDetails } from "@/components/orders/OrderReportDetails";
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PageShell title="订单进度" eyebrow="每一步都以真实状态为准"><OrderProgress id={id} /><OrderReportDetails id={id} /></PageShell>;
}
