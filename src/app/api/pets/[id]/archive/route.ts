import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { jsonOk, jsonError, handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { requirePetOwner } from "@/server/pets/permissions";
import { jsonRecord } from "@/server/pet-profile";
import { prisma } from "@/server/db";

const archiveBodySchema = z.object({
  archived: z.boolean(),
});

/** Owner archives or restores a pet profile (never hard-deletes; admin handles deletion). */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    await requirePetOwner(user.id, id);
    const input = archiveBodySchema.parse(await request.json());
    const current = await prisma.pet.findUnique({ where: { id }, select: { profile: true } });
    if (!current) return jsonError("NOT_FOUND", "宠物不存在", 404);
    const nextProfile = {
      ...jsonRecord(current.profile),
      ownerArchivedAt: input.archived ? new Date().toISOString() : null,
    };
    const pet = await prisma.pet.update({
      where: { id },
      data: { profile: nextProfile as Prisma.InputJsonValue },
    });
    return jsonOk({ pet });
  } catch (error) {
    return handleError(error);
  }
}
