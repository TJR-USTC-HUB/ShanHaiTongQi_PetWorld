import { z, ZodError } from "zod";
import { NextResponse } from "next/server";
import { AuthError } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { assertRuntimeAvailable, ManagedStateError } from "@/server/admin/managed-state";

export { requireCurrentUser } from "@/server/auth/session";

export class V5ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "V5ApiError";
  }
}

const identityFields = new Set(["userId", "ownerId", "createdBy", "actor_id", "actorId", "confirmedBy", "resolvedBy"]);

export function assertNoIdentityOverride(obj: unknown): void {
  const pending = [obj];
  const visited = new WeakSet<object>();
  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);

    const entries = value instanceof URLSearchParams ? value.entries() : Object.entries(value);
    for (const [key, child] of entries) {
      if (identityFields.has(key)) {
        throw new V5ApiError("IDENTITY_FIELD_FORBIDDEN", "禁止在请求中传递身份字段", 400);
      }
      pending.push(child);
    }
  }
}

/**
 * Owner gate for pet-scoped writes. Archives/disabled pets still resolve for
 * historical reads but cannot be written to; API callers receive an explicit
 * 409 so a stale tab cannot accidentally create new care data.
 */
export async function assertOwner(petId: string, userId: string) {
  const pet = await prisma.pet.findUnique({ where: { id: petId } });
  if (!pet || pet.ownerId !== userId) {
    throw new V5ApiError("PET_FORBIDDEN", "无权访问该宠物档案", 403);
  }
  try {
    await assertRuntimeAvailable("pets", pet.id, { allowArchived: true });
  } catch (error) {
    if (error instanceof ManagedStateError && error.code === "RECORD_DISABLED") {
      throw new V5ApiError("PET_DISABLED", "该宠物档案已停用，不能修改", 409);
    }
    throw error;
  }
  // Archived owner check: writing is blocked explicitly (409) while reads still work.
  const state = await assertRuntimeAvailable("pets", pet.id, {}, undefined);
  void state;
  return pet;
}

export async function assertOrderParticipant(orderId: string, userId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { provider: { select: { userId: true } } },
  });
  if (!order) throw new V5ApiError("ORDER_NOT_FOUND", "订单不存在", 404);
  if (order.ownerId !== userId && order.sitterId !== userId && order.provider?.userId !== userId) {
    throw new V5ApiError("ORDER_FORBIDDEN", "无权访问该订单", 403);
  }
  return order;
}

function responseInit(traceId: string, status: number): ResponseInit {
  return { status, headers: { "x-trace-id": traceId, "cache-control": "no-store" } };
}

export function v5JsonOk<T>(data: T, traceId: string, status = 200) {
  return NextResponse.json({ ok: true, data, error: null, trace_id: traceId }, responseInit(traceId, status));
}

export function v5JsonError(err: unknown, traceId: string) {
  let error: V5ApiError;
  if (err instanceof V5ApiError) error = err;
  else if (err instanceof ManagedStateError) { error = new V5ApiError(err.code, err.message, 409); }
  else if (err instanceof ZodError || err instanceof SyntaxError) {
    error = new V5ApiError("VALIDATION_ERROR", "请求参数不正确", 400);
  } else if (err instanceof AuthError) {
    error = new V5ApiError(err.code, err.message, err.code === "UNAUTHORIZED" ? 401 : 403);
  } else {
    error = new V5ApiError("INTERNAL_ERROR", "服务暂时不可用", 500);
  }
  return NextResponse.json({
    ok: false,
    data: null,
    error: { code: error.code, message: error.message, details: error.details },
    trace_id: traceId,
  }, responseInit(traceId, error.httpStatus));
}

export const careTypeSchema = z.enum(["FEED", "WATER", "EXCRETION", "WALK", "MED", "VET", "GROOM", "WEIGHT", "BEHAVIOR", "OTHER"]);
export const careEntrySchema = z.object({
  type: careTypeSchema,
  value: z.string().max(2000).optional(),
  unit: z.string().max(100).optional(),
  note: z.string().max(4000).optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  shareable: z.boolean().optional(),
}).strict();

export function assertActiveOrder(status: string) {
  if (!["confirmed", "in_service", "paid"].includes(status.toLowerCase())) {
    throw new V5ApiError("ORDER_NOT_ACTIVE", "订单不在活跃状态", 409);
  }
}
