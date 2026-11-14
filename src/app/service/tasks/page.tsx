import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export default async function SitterTasksPage() {
  const user = await getCurrentUser();
  const provider = user ? await prisma.providerProfile.findFirst({ where: { userId: user.id, status: "approved", isListed: true }, select: { id: true } }) : null;
  const orders = provider ? await prisma.order.findMany({ where: { providerId: provider.id, status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"] } }, orderBy: { updatedAt: "asc" }, select: { id: true, status: true, pet: { select: { name: true, species: true } } } }) : [];
  return <PageShell title="任务" eyebrow="只显示分配给当前账号的订单"><Card>{orders.length ? orders.map((order) => <Link className="history-item" href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {order.pet.species}</strong><span>{order.status} · 打开订单</span></Link>) : <EmptyState title="暂时没有待执行任务" description="被指定并确认接单后，任务会出现在这里。" />}</Card></PageShell>;
}
