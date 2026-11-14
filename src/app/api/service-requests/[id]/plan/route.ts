import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { generateCarePlan } from "@/server/service";
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const plan = await generateCarePlan(id, user.id); return jsonOk({ plan }, { status: 201 }); } catch (error) { return handleError(error); } }
