import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { requirePageUser } from "@/server/auth/page-user";
import { prisma } from "@/server/db";

export default async function CalendarPage() {
  const user = await requirePageUser("/calendar");
  const orders = await prisma.order.findMany({ where: { ownerId: user.id, status: "COMPLETED" }, orderBy: { updatedAt: "desc" }, take: 60, select: { id: true, updatedAt: true, pet: { select: { name: true } }, reportsV13: { orderBy: { version: "desc" }, take: 1, select: { id: true, status: true } } } });
  return <PageShell title="喂养日历" eyebrow="按已完成服务留下记录"><Card>{orders.length ? <div className="calendar-list">{orders.map((order) => <Link className="history-item" href={`/orders/${order.id}`} key={order.id}><strong>{order.pet.name} · {new Date(order.updatedAt).toLocaleDateString("zh-CN")}</strong><span>{order.reportsV13[0]?.status === "ACCEPTED" ? "报告已确认" : "报告处理中"}</span></Link>)}</div> : <EmptyState title="日历还没有爪印" description="完成一次照护并确认报告后，这里会按日期留下记录。" />}</Card></PageShell>;
}
