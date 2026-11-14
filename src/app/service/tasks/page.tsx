import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState, StatusCard } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

const statusLabels: Record<string, string> = {
  PROVIDER_PENDING: "待确认",
  CONFIRMED: "已接受",
  IN_PROGRESS: "履约中",
  COMPLETED: "已完成",
  ARCHIVED: "已归档",
};

export default async function SitterTasksPage({ searchParams }: { searchParams: Promise<{ registered?: string }> }) {
  const user = await getCurrentUser();
  const params = await searchParams;
  const profile = user ? await prisma.providerProfile.findFirst({ where: { userId: user.id }, select: { id: true, status: true, isListed: true } }) : null;
  const bookable = profile?.status === "approved" && profile.isListed;
  const [activeOrders, historyOrders] = bookable ? await Promise.all([
    prisma.order.findMany({ where: { providerId: profile.id, status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"] } }, orderBy: { updatedAt: "asc" }, select: { id: true, status: true, updatedAt: true, pet: { select: { name: true, species: true } } } }),
    prisma.order.findMany({ where: { providerId: profile.id, status: { in: ["COMPLETED", "ARCHIVED"] } }, orderBy: { updatedAt: "desc" }, take: 50, select: { id: true, status: true, updatedAt: true, pet: { select: { name: true, species: true } } } }),
  ]) : [[], []];
  const recommended = activeOrders.filter((order) => order.status === "PROVIDER_PENDING");
  const accepted = activeOrders.filter((order) => order.status !== "PROVIDER_PENDING");
  return <PageShell title="任务" eyebrow="推荐任务、已接受任务和历史任务">
    {params.registered === "1" && <StatusCard type="success" title="注册已提交" description="已提交，当前状态：资料人工审核。审核通过后会展示可接单任务。" />}
    {!profile && <Card><StatusCard type="empty" title="先完成服务方资料" description="填写服务类型、服务区域和经验后，资料会进入人工审核。" action={<Link className="text-link" href="/service/become-provider">去填写资料</Link>} /></Card>}
    {profile && !bookable && <><Card><StatusCard type={profile.status === "rejected" ? "error" : "loading"} title={profile.status === "rejected" ? "资料需要重新提交" : "资料人工审核中"} description={profile.status === "rejected" ? "请回到资料页补充后重新提交。" : "审核通过后才能看到可接单任务并接受订单。"} action={<Link className="text-link" href="/service/become-provider">查看资料页</Link>} /></Card><Card><h2>推荐任务</h2><EmptyState title="审核通过后展示推荐任务" description="任务会按服务类型、区域和物种匹配，符合条件的订单会出现在这里。" /></Card></>}
    {bookable && <>
      <Card><h2>推荐任务</h2>{recommended.length ? recommended.map((order) => <Link className="history-item" href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {order.pet.species}</strong><span>{statusLabels[order.status]} · 查看任务详情</span></Link>) : <EmptyState title="暂时没有推荐任务" description="符合你的服务范围的新任务会出现在这里。" />}</Card>
      <Card><h2>已接受任务</h2>{accepted.length ? accepted.map((order) => <Link className="history-item" style={{ background: "var(--trust-soft)" }} href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {order.pet.species}</strong><span>{statusLabels[order.status]} · 查看任务线</span></Link>) : <EmptyState title="还没有已接受任务" description="接受推荐任务后，任务线会出现在这里。" />}</Card>
      <Card><h2>历史任务</h2>{historyOrders.length ? historyOrders.map((order) => <Link className="history-item" href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {order.pet.species}</strong><span>{statusLabels[order.status]} · {new Date(order.updatedAt).toLocaleDateString("zh-CN")} · 查看详情</span></Link>) : <EmptyState title="还没有历史任务" description="完成的任务会自动移到这里。" />}</Card>
    </>}
  </PageShell>;
}
