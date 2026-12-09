import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { executeAdminTaskReverify, readAdminTaskReverify } from "@/server/admin/task-reverify";

type Context = { params: Promise<{ id: string; taskId: string }> };
export async function GET(_request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER", "SUPPORT"]);
    const { id, taskId } = await context.params;
    return jsonOk(await readAdminTaskReverify(admin.id, id, taskId), { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return handleError(error); }
}
export async function POST(request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPER", "SUPPORT"]);
    const { id, taskId } = await context.params;
    const body = z.object({ reason: z.string().trim().min(3).max(500) }).strict().parse(await request.json());
    const requestKey = request.headers.get("idempotency-key");
    if (!requestKey) throw new V5ApiError("INVALID_INPUT", "缺少重验请求编号", 400);
    return jsonOk(await executeAdminTaskReverify({ adminId: admin.id, orderId: id, taskId, reason: body.reason, requestKey }));
  } catch (error) { return handleError(error); }
}
