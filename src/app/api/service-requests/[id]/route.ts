import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getServiceRequestForUser } from "@/server/service";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const item = await getServiceRequestForUser(id, user.id); if (!item) return jsonError("NOT_FOUND", "需求不存在", 404); const plan = item.carePlans?.[0] ?? null; return jsonOk({ request: item, plan }); } catch (error) { return handleError(error); } }
