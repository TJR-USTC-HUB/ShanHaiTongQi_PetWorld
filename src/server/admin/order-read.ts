import { OrderStatusV13, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";

const summarySelect = {
  id: true, source: true, status: true, serviceType: true, district: true,
  priceCents: true, createdAt: true, updatedAt: true,
  owner: { select: { id: true, displayName: true } },
  sitter: { select: { id: true, displayName: true } },
  provider: { select: { id: true, businessName: true, type: true } },
  pet: { select: { id: true, name: true, species: true } },
  _count: { select: { eventsV13: true, issuesV13: true, complaints: true } },
} satisfies Prisma.OrderSelect;

export async function listAdminOrders(input: { q?: string; status?: OrderStatusV13; page: number }) {
  const q = input.q?.trim();
  const where: Prisma.OrderWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(q ? { OR: [
      { id: { contains: q } },
      { owner: { displayName: { contains: q, mode: "insensitive" } } },
      { sitter: { displayName: { contains: q, mode: "insensitive" } } },
      { provider: { businessName: { contains: q, mode: "insensitive" } } },
    ] } : {}),
  };
  const pageSize = 20;
  const [orders, total] = await Promise.all([
    prisma.order.findMany({ where, select: summarySelect, orderBy: { createdAt: "desc" }, skip: (input.page - 1) * pageSize, take: pageSize }),
    prisma.order.count({ where }),
  ]);
  return { orders, total, page: input.page, pageSize };
}

export async function readAdminOrder(id: string) {
  return prisma.order.findUnique({ where: { id }, select: summarySelect });
}
