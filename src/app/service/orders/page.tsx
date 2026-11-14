import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export default async function SitterOrdersPage() {
  const user = await getCurrentUser();
  const provider = user ? await prisma.providerProfile.findFirst({ where: { userId: user.id }, select: { id: true } }) : null;
  const orders = provider ? await prisma.order.findMany({ where: { providerId: provider.id, status: { in: ["COMPLETED", "ARCHIVED"] } }, orderBy: { updatedAt: "desc" }, take: 50, select: { id: true, status: true, priceCents: true, updatedAt: true, pet: { select: { name: true } } } }) : [];
  return <PageShell title="历史任务" eyebrow="已完成任务、验收状态和收入"><Card>{orders.length ? orders.map((order) => <Link className="history-item" href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {order.status === "ARCHIVED" ? "已归档" : "已完成"}</strong><span>{new Date(order.updatedAt).toLocaleDateString("zh-CN")} · {order.priceCents === null ? "待报价" : `¥${(order.priceCents / 100).toFixed(2)}`}</span></Link>) : <EmptyState title="还没有历史任务" description="完成的任务会从任务列表移到这里，并保留报告入口和收入摘要。" />}</Card></PageShell>;
}
