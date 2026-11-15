import { OrderStatusV13 } from "@prisma/client";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { listAdminOrders } from "@/server/admin/order-read";

const schema = z.object({ q: z.string().trim().max(80).optional(), status: z.nativeEnum(OrderStatusV13).optional(), serviceType: z.enum(["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"]).optional(), page: z.coerce.number().int().min(1).max(10000).default(1) });

export async function GET(request: Request) {
  try { await requireAdmin(["SUPPORT", "SUPER"]); const query = schema.parse(Object.fromEntries(new URL(request.url).searchParams)); return jsonOk(await listAdminOrders(query), { headers: { "cache-control": "no-store" } }); }
  catch (error) { return handleError(error); }
}
