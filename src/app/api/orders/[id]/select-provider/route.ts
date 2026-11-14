import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { selectProductProvider } from "@/server/orders/product-system";

const schema = z.object({ providerId: z.string().min(1), idempotencyKey: z.string().trim().min(8).max(128).optional() }).strict();
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try { const user = await requireCurrentUser(); const { id } = await context.params; const input = schema.parse(await request.json()); return jsonOk({ order: await selectProductProvider(id, user.id, input.providerId) }); }
  catch (error) { return handleError(error); }
}
