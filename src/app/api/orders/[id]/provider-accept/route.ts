import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { providerAcceptProductOrder } from "@/server/orders/product-system";
import { z } from "zod";
const schema = z.object({ quoteCents: z.number().int().nonnegative().optional() }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const user = await requireCurrentUser(); const { id } = await context.params; const input = schema.parse(await request.json().catch(() => ({}))); return jsonOk(await providerAcceptProductOrder(id, user.id, undefined, input.quoteCents)); }
  catch (error) { return handleError(error); }
}
