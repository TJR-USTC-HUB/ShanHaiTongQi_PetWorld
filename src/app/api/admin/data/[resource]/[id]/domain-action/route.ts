import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { describeManagedActions, executeManagedAction } from "@/server/admin/managed-actions";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ resource: string; id: string }> };

const actionSchema = z.object({
  action: z.string().trim().min(1).max(120),
  data: z.record(z.unknown()).refine((value) => !Array.isArray(value), { message: "data 必须是 JSON 对象" }),
  reason: z.string().trim().min(3).max(1000),
  idempotencyKey: z.string().trim().min(4).max(200),
  expectedRevision: z.number().int().min(0).optional(),
});

export async function GET(_request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    if (typeof resource !== "string" || resource.trim().length === 0) {
      throw new V5ApiError("INVALID_INPUT", "缺少管理资源标识", 400);
    }
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new V5ApiError("INVALID_INPUT", "缺少记录编号", 400);
    }
    const result = await describeManagedActions({ id: admin.id, role: "SUPER" }, resource, id);
    return jsonOk(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    if (typeof resource !== "string" || resource.trim().length === 0) {
      throw new V5ApiError("INVALID_INPUT", "缺少管理资源标识", 400);
    }
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new V5ApiError("INVALID_INPUT", "缺少记录编号", 400);
    }
    const body = actionSchema.parse(await request.json());
    const result = await executeManagedAction(
      { id: admin.id, role: "SUPER" },
      resource,
      id,
      {
        action: body.action,
        data: body.data,
        reason: body.reason,
        idempotencyKey: body.idempotencyKey,
        ...(body.expectedRevision !== undefined ? { expectedRevision: body.expectedRevision } : {}),
      },
    );
    return jsonOk(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return handleError(error);
  }
}
