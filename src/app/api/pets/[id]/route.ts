import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { jsonOk, jsonError, handleError } from "@/app/api/_utils";
import { updatePetSchema } from "@/lib/schemas";
import { requireCurrentUser } from "@/server/auth/session";
import { requirePetOwner } from "@/server/pets/permissions";
import { profileAliases } from "@/server/pet-profile";
import { prisma } from "@/server/db";
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const pet = await prisma.pet.findFirst({ where: { id, ownerId: user.id } }); if (!pet) return jsonError("NOT_FOUND", "宠物不存在", 404); return jsonOk({ pet }); } catch (error) { return handleError(error); } }
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; await requirePetOwner(user.id, id); const input = updatePetSchema.parse(await request.json()); const pet = await prisma.pet.update({ where: { id }, data: { ...input, profile: input.profile ? (profileAliases(input.profile) as Prisma.InputJsonValue) : undefined, publicPrefs: input.publicPrefs ? (input.publicPrefs as Prisma.InputJsonValue) : undefined } }); return jsonOk({ pet }); } catch (error) { return handleError(error); } }
