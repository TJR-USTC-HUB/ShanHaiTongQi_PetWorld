import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { jsonOk, handleError } from "@/app/api/_utils";
import { createPetSchema } from "@/lib/schemas";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { corePetProfileSchema } from "@/server/pet-profile";
function makeSlug(name: string) { return `${name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-|-$/g, "") || "pet"}-${randomBytes(4).toString("hex")}`; }
export async function GET() { try { const user = await requireCurrentUser(); const pets = await prisma.pet.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: "asc" } }); return jsonOk({ pets }); } catch (error) { return handleError(error); } }
export async function POST(request: NextRequest) { try { const user = await requireCurrentUser(); const input = createPetSchema.extend({ profile: corePetProfileSchema.optional() }).parse(await request.json()); const pet = await prisma.pet.create({ data: { ownerId: user.id, slug: makeSlug(input.name), name: input.name, species: input.species, birthApprox: input.birthApprox, profile: (input.profile ?? {}) as Prisma.InputJsonValue, publicPrefs: (input.publicPrefs ?? { isPublic: false, showAvatar: true }) as Prisma.InputJsonValue } }); return jsonOk({ pet }, { status: 201 }); } catch (error) { return handleError(error); } }
