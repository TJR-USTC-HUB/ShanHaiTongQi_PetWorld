import { OrderStatusV13, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { getWalkTrackForAdmin } from "@/server/orders/fulfillment";

const summarySelect = {
  id: true, source: true, status: true, serviceType: true, district: true,
  priceCents: true, createdAt: true, updatedAt: true,
  owner: { select: { id: true, displayName: true } },
  sitter: { select: { id: true, displayName: true } },
  provider: { select: { id: true, businessName: true, type: true } },
  pet: { select: { id: true, name: true, species: true } },
  _count: { select: { eventsV13: true, issuesV13: true, complaints: true } },
} satisfies Prisma.OrderSelect;

export async function listAdminOrders(input: { q?: string; status?: OrderStatusV13; serviceType?: string; page: number }) {
  const q = input.q?.trim();
  const where: Prisma.OrderWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    // 旧值 CAT_HOME_VISIT 与 PET_HOME_VISIT 都算“上门喂养照护”
    ...(input.serviceType ? { serviceType: input.serviceType === "PET_HOME_VISIT" ? { in: ["PET_HOME_VISIT", "CAT_HOME_VISIT"] } : input.serviceType } : {}),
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

/** 后台订单详情里的“任务与核验”：每个任务的状态、最新核验结论和核验记录，遛狗单附实时轨迹摘要。 */
export async function getAdminFulfillment(id: string) {
  const order = await prisma.order.findUnique({ where: { id }, select: { serviceType: true } });
  if (!order) return null;
  const tasks = await prisma.taskV13.findMany({
    where: { orderId: id }, orderBy: [{ visitId: "asc" }, { sequenceNo: "asc" }, { createdAt: "asc" }],
    select: {
      id: true, code: true, title: true, subjectName: true, status: true, fulfillmentState: true, submittedAt: true,
      evidences: { orderBy: { createdAt: "asc" }, select: { id: true, evidenceRole: true, sourceState: true, capturedAt: true, receivedAt: true } },
      verifications: { orderBy: { version: "desc" }, take: 1, select: { version: true, fulfillmentState: true, ruleFindings: true, reason: true, createdAt: true } },
    },
  });
  return { serviceType: order.serviceType, tasks, walk: order.serviceType === "DOG_WALKING" ? await getWalkTrackForAdmin(id) : null };
}
