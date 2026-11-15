import { OrderStatusV13 } from "@prisma/client";
import { z } from "zod";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { DemoOrderError, readDemoOrderStatus, setDemoOrderStatus } from "@/server/admin/order-demo";

function onError(error: unknown) { return error instanceof DemoOrderError ? jsonError(error.code, error.message, error.status) : handleError(error); }

const schema = z.object({ status: z.union([z.nativeEnum(OrderStatusV13), z.literal("ACTUAL")]), idempotencyKey: z.string().uuid() }).strict();

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    return jsonOk(await readDemoOrderStatus((await context.params).id, admin.id));
  } catch (error) { return onError(error); }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const input = schema.parse(await request.json());
    return jsonOk(await setDemoOrderStatus({ ...input, orderId: (await context.params).id, adminId: admin.id }));
  } catch (error) { return onError(error); }
}
