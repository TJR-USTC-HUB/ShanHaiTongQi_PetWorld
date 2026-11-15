import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { assertDemoLocationAllowed, checkInVisit } from "@/server/orders/fulfillment";
const schema = z.object({ latitude: z.number().optional(), longitude: z.number().optional(), accuracyM: z.number().nonnegative().optional(), denied: z.boolean().optional(), demo: z.boolean().optional(), capturedAt: z.string().optional(), idempotencyKey: z.string().min(1).optional() }).strict();
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const input = schema.parse(await request.json().catch(() => ({}))); assertDemoLocationAllowed(input.demo); return jsonOk(await checkInVisit({ visitId: id, actorId: user.id, location: input, idempotencyKey: input.idempotencyKey })); } catch (error) { return handleError(error); } }
