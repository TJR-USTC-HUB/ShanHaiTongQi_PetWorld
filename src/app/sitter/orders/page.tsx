import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { orderStatusLabels } from "@/lib/status-labels";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export default async function SitterCurrentOrderPage() {
  const user = await getCurrentUser();
  const provider = user ? await prisma.providerProfile.findFirst({ where: { userId: user.id }, select: { id: true } }) : null;
  const order = provider ? await prisma.order.findFirst({ where: { providerId: provider.id, status: { in: ["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"] } }, orderBy: { updatedAt: "desc" }, select: { id: true, status: true, pet: { select: { name: true, species: true } } } }) : null;
  return <PageShell title="进行中" eyebrow="当前订单的任务线">{order ? <Card><Link className="history-item" href={`/sitter/orders/${order.id}`}><strong>{order.pet.name} · {order.pet.species}</strong><span>{orderStatusLabels[order.status as keyof typeof orderStatusLabels] ?? order.status} · 打开任务线</span></Link></Card> : <Card><EmptyState title="暂无进行中的订单" description="接受任务后，当前订单会出现在这里。" /></Card>}</PageShell>;
}
