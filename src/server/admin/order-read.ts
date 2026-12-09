import { z } from "zod";
import { OrderSource, OrderStatusV13, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { getWalkTrackForAdmin } from "@/server/orders/fulfillment";
import { recordAdminAction } from "./audit";
import { adminListFields, createdAtRange, dateRangeError, isOrderedDateRange, listPagination } from "./list-query";

export const adminOrdersListSchema = z.object({
  ...adminListFields,
  status: z.nativeEnum(OrderStatusV13).optional(),
  serviceType: z.enum(["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"]).optional(),
  source: z.nativeEnum(OrderSource).optional(),
  district: z.string().trim().min(1).max(80).optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "priceCents", "status", "district"]).optional(),
}).refine(isOrderedDateRange, dateRangeError);

const summarySelect = {
  id: true, source: true, status: true, serviceType: true, district: true,
  priceCents: true, createdAt: true, updatedAt: true,
  owner: { select: { id: true, displayName: true } },
  sitter: { select: { id: true, displayName: true } },
  provider: { select: { id: true, businessName: true, type: true } },
  pet: { select: { id: true, name: true, species: true } },
  _count: { select: { eventsV13: true, issuesV13: true, complaints: true } },
} satisfies Prisma.OrderSelect;

export async function listAdminOrders(input: z.infer<typeof adminOrdersListSchema>) {
  const { q, source, district, sortBy = "createdAt", sortDir = "desc" } = input;
  const { page, pageSize, skip } = listPagination(input);
  const createdAt = createdAtRange(input);
  const where: Prisma.OrderWhereInput = {
    ...(source ? { source } : {}),
    ...(district ? { district } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(input.status ? { status: input.status } : {}),
    // 旧值 CAT_HOME_VISIT 与 PET_HOME_VISIT 都算“上门喂养照护”
    ...(input.serviceType ? { serviceType: input.serviceType === "PET_HOME_VISIT" ? { in: ["PET_HOME_VISIT", "CAT_HOME_VISIT"] } : input.serviceType } : {}),
    ...(q ? { OR: [
      { id: { contains: q } },
      { pet: { name: { contains: q, mode: "insensitive" } } },
      { owner: { displayName: { contains: q, mode: "insensitive" } } },
      { sitter: { displayName: { contains: q, mode: "insensitive" } } },
      { provider: { businessName: { contains: q, mode: "insensitive" } } },
    ] } : {}),
  };
  const [orders, total] = await Promise.all([
    prisma.order.findMany({ where, select: summarySelect, orderBy: [{ [sortBy]: sortDir }, { id: sortDir }], skip, take: pageSize }),
    prisma.order.count({ where }),
  ]);
  return { orders, total, page, pageSize };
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

function asRecord(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The order workspace receives only display fields; private address and phone
 * are returned by a separate, audited request after an administrator clicks. */
export async function readAdminOrderDetail(id: string) {
  const order = await prisma.order.findUnique({ where: { id }, select: {
    ...summarySelect,
    ownerConfirmedAt: true, providerConfirmedAt: true,
    pet: { select: { id: true, name: true, species: true, avatarMediaId: true } },
    contracts: { orderBy: { version: "desc" }, select: {
      id: true, version: true, approvalStatus: true, approvedByOwnerAt: true,
      acceptedByProviderAt: true, createdAt: true, content: true,
    } },
    visitsV13: { orderBy: { createdAt: "asc" }, select: {
      id: true, plannedStart: true, plannedEnd: true, checkinState: true,
      checkoutState: true, checkinAt: true, checkoutAt: true, createdAt: true,
      tasks: { orderBy: { sequenceNo: "asc" }, select: {
        id: true, code: true, title: true, subjectName: true, status: true,
        fulfillmentState: true, contractVersion: true, submittedAt: true, submission: true,
        evidences: { orderBy: { receivedAt: "asc" }, select: {
          id: true, evidenceRole: true, sourceState: true, duplicateFlag: true,
          receivedAt: true, capturedAt: true, capturedAtSource: true, withdrawnAt: true, withdrawalReason: true,
        } },
        verifications: { orderBy: { version: "desc" }, take: 1, select: {
          id: true, version: true, fulfillmentState: true, reason: true, createdAt: true,
        } },
        issues: { select: { id: true, type: true, status: true, reason: true } },
        _count: { select: { trackPoints: true } },
      } },
    } },
    reportsV13: { orderBy: { version: "desc" }, select: {
      id: true, version: true, status: true, snapshot: true, acceptedAt: true, createdAt: true,
    } },
    billingEntriesV13: { select: {
      id: true, feeType: true, grossAmountCents: true, platformFeeCents: true,
      providerShareCents: true, state: true,
    } },
  } });
  if (!order) return null;
  return {
    ...order,
    contracts: order.contracts.map(({ content, ...contract }) => ({
      ...contract,
      taskTitles: Array.isArray(asRecord(content).tasks)
        ? (asRecord(content).tasks as unknown[]).flatMap((task) => {
          const title = asRecord(task as Prisma.JsonValue).title;
          return typeof title === "string" ? [title] : [];
        })
        : [],
    })),
    reportsV13: order.reportsV13.map(({ snapshot, ...report }) => ({
      ...report,
      summary: typeof asRecord(snapshot).summary === "string" ? String(asRecord(snapshot).summary).slice(0, 120) : null,
    })),
  };
}

export async function revealAdminOrderContact(id: string, adminId: string) {
  const order = await prisma.order.findUnique({ where: { id }, select: {
    id: true, serviceAddressSnapshot: true,
    owner: { select: { phone: true } }, sitter: { select: { phone: true } },
  } });
  if (!order) return null;
  const address = asRecord(order.serviceAddressSnapshot);
  const serviceAddress = {
    label: typeof address.label === "string" ? address.label : null,
    city: typeof address.city === "string" ? address.city : null,
    district: typeof address.district === "string" ? address.district : null,
    detail: typeof address.detail === "string" ? address.detail : null,
  };
  await recordAdminAction({ adminId, action: "ORDER_CONTACT_VIEW", targetType: "Order", targetId: id,
    detail: { fields: ["serviceAddress", "ownerPhone", "sitterPhone"] } });
  return { serviceAddress, ownerPhone: order.owner.phone, sitterPhone: order.sitter?.phone ?? null };
}
