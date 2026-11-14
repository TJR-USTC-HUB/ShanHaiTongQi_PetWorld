import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getServiceReportByIdForUser } from "@/server/service";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const report = await getServiceReportByIdForUser(id, user.id); return jsonOk({ report }); } catch (error) { return handleError(error); } }
