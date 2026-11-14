import { PageShell } from "@/components/layout/PageShell";
import { OwnerOrders } from "@/components/orders/OwnerOrders";

export default function OrdersPage() {
  return <PageShell title="我的订单" eyebrow="所有服务都可以回到订单查看"><OwnerOrders /></PageShell>;
}
