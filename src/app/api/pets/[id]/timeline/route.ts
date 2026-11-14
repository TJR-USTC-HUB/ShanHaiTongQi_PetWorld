import { NextRequest } from "next/server";
import { jsonOk, jsonError, handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { listPetTimeline } from "@/server/pets/world";
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const events = await listPetTimeline(id, user.id); if (!events) return jsonError("NOT_FOUND", "宠物不存在", 404); return jsonOk({ events }); } catch (error) { return handleError(error); } }
