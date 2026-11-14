import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createMerchantOrder } from "@/server/orders/product-system";

const schema = z.object({ ownerId: z.string().min(1), petId: z.string().min(1), providerId: z.string().min(1), district: z.string().trim().min(1).max(80).optional(), requestRaw: z.string().max(10_000).optional(), requestParsed: z.record(z.unknown()).optional() }).strict();

/** Merchant-owned entry. The owner still has to confirm the contract later. */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = schema.parse(await request.json());
    const order = await createMerchantOrder({ ...input, merchantUserId: user.id, requestParsed: input.requestParsed as Prisma.InputJsonValue | undefined });
    return jsonOk({ order }, { status: 201 });
  } catch (error) { return handleError(error); }
}
