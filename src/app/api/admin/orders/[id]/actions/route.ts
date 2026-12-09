import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { AdminRole, AdminAuthError, requireAdmin } from "@/server/admin/auth";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";
import { executeAdminOrderAction, type CancellationRequestView } from "@/server/orders/actions";

const CANCELLATION_LIMIT = 50;

/** Safe admin-facing cancellation record. Deliberately drops idempotencyKey and
 * orderId so the read surface cannot leak dedupe/ordering internals. */
type AdminCancellationView = CancellationRequestView;

export type AdminCancellationReadView = {
  orderId: string;
  orderStatus: string;
  cancellations: AdminCancellationView[];
  pendingRequestId: string | null;
  canDecide: boolean;
  viewer: { id: string; role: AdminRole };
};

const adminActionSchema = z
  .object({
    action: z.enum(["CANCEL_APPROVE", "CANCEL_DECLINE"]),
    reason: z.string().trim().min(1).max(500),
    requestId: z.string().min(1).max(64),
  })
  .strict();

function toSafeCancellation(row: {
  id: string;
  requestedById: string;
  reason: string;
  status: string;
  decisionReason: string | null;
  decidedById: string | null;
  decidedByType: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}): AdminCancellationView {
  const status: AdminCancellationView["status"] = row.status === "APPROVED" ? "APPROVED" : row.status === "DECLINED" ? "DECLINED" : "PENDING";
  return {
    id: row.id,
    requestedById: row.requestedById,
    reason: row.reason,
    status,
    decisionReason: row.decisionReason,
    decidedById: row.decidedById,
    decidedByType: row.decidedByType,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Read-only admin surface. SUPPORT and SUPER may view; canDecide is derived
 * from the current DB-verified admin session (SUPER) plus a pending request.
 * The role comes from requireAdmin, never from the request. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin([AdminRole.SUPPORT, AdminRole.SUPER]);
    const { id } = await context.params;
    const order = await prisma.order.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    const rows = await prisma.orderCancellationRequest.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: "desc" },
      take: CANCELLATION_LIMIT,
      select: {
        id: true,
        requestedById: true,
        reason: true,
        status: true,
        decisionReason: true,
        decidedById: true,
        decidedByType: true,
        decidedAt: true,
        createdAt: true,
      },
    });
    const cancellations = rows.map(toSafeCancellation);
    const pending = cancellations.find((item) => item.status === "PENDING") ?? null;
    const canDecide = admin.role === AdminRole.SUPER && pending !== null;
    const view: AdminCancellationReadView = {
      orderId: order.id,
      orderStatus: order.status,
      cancellations,
      pendingRequestId: pending?.id ?? null,
      canDecide,
      viewer: { id: admin.id, role: admin.role },
    };
    const response = jsonOk(view);
    response.headers.set("cache-control", "no-store, max-age=0");
    return response;
  } catch (error) {
    return handleError(error);
  }
}

/** Admin cancellation decisions are restricted to SUPER. The real admin id is
 * passed through; we never impersonate the owner or provider. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin([AdminRole.SUPER]);
    const { id } = await context.params;
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey) throw new OrderError("CONFLICT", "缺少 Idempotency-Key 请求头");
    if (idempotencyKey.length > 128) throw new OrderError("CONFLICT", "Idempotency-Key 过长");
    const body = adminActionSchema.parse(await request.json());
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
    // AdminRole.SUPER also passes the guard; explicit check prevents scope creep.
    if (admin.role !== AdminRole.SUPER) throw new AdminAuthError("FORBIDDEN", "只有超级管理员可以处理取消申请", 403);
    const result = await executeAdminOrderAction({
      orderId: id,
      adminId: admin.id,
      action: body.action,
      reason: body.reason,
      requestId: body.requestId,
      idempotencyKey,
      ip,
    });
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
