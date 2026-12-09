import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createMerchantOrder, listOwnerOrders, type OwnerOrderFilter } from "@/server/orders/product-system";

const schema = z.object({ ownerId: z.string().min(1), petId: z.string().min(1), providerId: z.string().min(1), district: z.string().trim().min(1).max(80).optional(), requestRaw: z.string().max(10_000).optional(), requestParsed: z.record(z.unknown()).optional() }).strict();
const listSchema = z.object({ hidden: z.enum(["true", "false"]).default("false"), search: z.string().trim().max(100).optional(), status: z.enum(["ACTIVE", "ACCEPTANCE_PENDING", "COMPLETED", "CANCELLED", "DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ARCHIVED"] as const).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(10) });

export async function GET(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = listSchema.parse({ hidden: request.nextUrl.searchParams.get("hidden") ?? undefined, search: request.nextUrl.searchParams.get("search") ?? undefined, status: request.nextUrl.searchParams.get("status") ?? undefined, page: request.nextUrl.searchParams.get("page") ?? undefined, pageSize: request.nextUrl.searchParams.get("pageSize") ?? undefined });
    return jsonOk(await listOwnerOrders({ ownerId: user.id, hidden: input.hidden === "true", search: input.search, filter: input.status as OwnerOrderFilter | undefined, page: input.page, pageSize: input.pageSize }));
  } catch (error) { return handleError(error); }
}

/** Merchant-owned entry. The owner still has to confirm the contract later. */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = schema.parse(await request.json());
    const order = await createMerchantOrder({ ...input, merchantUserId: user.id, requestParsed: input.requestParsed as Prisma.InputJsonValue | undefined });
    return jsonOk({ order }, { status: 201 });
  } catch (error) { return handleError(error); }
}
