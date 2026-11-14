import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { rateProductOrder } from "@/server/orders/product-system";

const schema = z.object({ kind: z.enum(["plan", "service"]), score: z.number().int().min(1).max(5), sessionId: z.string().min(1).optional() }).strict();
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try { const user = await requireCurrentUser(); const { id } = await context.params; const input = schema.parse(await request.json()); return jsonOk({ rating: await rateProductOrder({ orderId: id, actorId: user.id, ...input }) }, { status: 201 }); }
  catch (error) { return handleError(error); }
}
