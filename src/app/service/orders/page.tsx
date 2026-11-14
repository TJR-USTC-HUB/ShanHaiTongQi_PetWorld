import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export default async function SitterOrdersPage() {
  const user = await getCurrentUser();
  const provider = user ? await prisma.providerProfile.findFirst({ where: { userId: user.id, status: "approved", isListed: true }, select: { id: true } }) : null;
  const orders = provider ? await prisma.order.findMany({ where: { providerId: provider.id }, orderBy: { updatedAt: "desc" }, take: 50, select: { id: true, status: true, priceCents: true, updatedAt: true, pet: { select: { name: true } } } }) : [];
  return <PageShell title="任务线" eyebrow="订单、验收状态和收入"><Card>{orders.length ? orders.map((order) => <Link className="history-item" href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {order.status}</strong><span>{new Date(order.updatedAt).toLocaleDateString("zh-CN")} · {order.priceCents === null ? "待报价" : `¥${(order.priceCents / 100).toFixed(2)}`}</span></Link>) : <EmptyState title="还没有订单记录" description="完成的订单会在这里保留报告入口和收入摘要。" />}</Card></PageShell>;
}
