import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createServiceReport } from "@/server/service";
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; return jsonOk({ report: await createServiceReport(id, user.id) }, { status: 201 }); } catch (error) { return handleError(error); } }
