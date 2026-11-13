import { NextRequest } from "next/server";
import { jsonOk, jsonError, handleError } from "@/app/api/_utils";
import { getPublicPet } from "@/server/pets/permissions";
export async function GET(_request: NextRequest, context: { params: Promise<{ slug: string }> }) { try { const { slug } = await context.params; const pet = await getPublicPet(slug); if (!pet) return jsonError("NOT_FOUND", "公开宠物不存在", 404); return jsonOk({ pet }); } catch (error) { return handleError(error); } }
