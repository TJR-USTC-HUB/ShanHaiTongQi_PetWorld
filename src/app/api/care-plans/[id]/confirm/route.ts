import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { confirmCarePlan } from "@/server/service";
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const body = await request.json().catch(() => ({})); const plan = await confirmCarePlan(id, user.id, body.taskUpdates); return jsonOk({ plan }); } catch (error) { return handleError(error); } }
