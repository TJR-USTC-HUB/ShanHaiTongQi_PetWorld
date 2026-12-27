import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { jsonOk, handleError } from "@/app/api/_utils";
import { createPetSchema } from "@/lib/schemas";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { corePetProfileSchema, jsonRecord, normalizeCustomFields, profileAliases } from "@/server/pet-profile";
import { filterActiveIds } from "@/server/admin/managed-state";

function makeSlug(name: string) { return `${name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-|-$/g, "") || "pet"}-${randomBytes(4).toString("hex")}`; }

function isOwnerArchived(profile: unknown): boolean {
  const raw = jsonRecord(profile);
  return typeof raw.ownerArchivedAt === "string" && raw.ownerArchivedAt.trim().length > 0;
}

function petSearchText(pet: { name: string; species: string; birthApprox: string | null; profile: unknown }): string {
  const p = jsonRecord(pet.profile);
  const custom = normalizeCustomFields(p.customFields).map((item) => `${item.label} ${item.value}`).join(" ");
  const listText = (val: unknown) => Array.isArray(val) ? val.join(" ") : typeof val === "string" ? val : "";
  return [
    pet.name,
    pet.species,
    pet.birthApprox || "",
    listText(p.coatColor || p.color),
    listText(p.temperament || p.personality),
    listText(p.diet),
    listText(p.dietaryTaboo || p.taboos),
    listText(p.careReminders || p.careNotes),
    listText(p.healthNotes),
    custom,
  ].join(" ").toLowerCase();
}

/**
 * List owner pets filtered by admin ManagedRecordState and optional owner archive
 * status, keyword search, and pagination (default active; supports pageSize=10).
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const { searchParams } = new URL(request.url);
    const statusParam = searchParams.get("status") || "active";
    const status = statusParam === "archived" || statusParam === "all" ? statusParam : "active";
    const q = (searchParams.get("q") || "").trim().toLowerCase();
    const pageRaw = Number.parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const sizeParam = searchParams.get("pageSize");
    const pageSize = sizeParam ? Math.max(1, Math.min(50, Number.parseInt(sizeParam, 10) || 10)) : null;

    const candidates = await prisma.pet.findMany({
      where: { ownerId: user.id },
      select: { id: true },
    });
    const ids = candidates.map((p) => p.id);
    const { archivedIds, disabledIds } = await filterActiveIds("pets", ids);
    const excluded = new Set([...archivedIds, ...disabledIds]);
    const allVisible = await prisma.pet.findMany({
      where: { ownerId: user.id, id: { notIn: Array.from(excluded) } },
      orderBy: { createdAt: "desc" },
    });

    const activeList = allVisible.filter((p) => !isOwnerArchived(p.profile));
    const archivedList = allVisible.filter((p) => isOwnerArchived(p.profile));
    const pool = status === "archived" ? archivedList : status === "all" ? allVisible : activeList;
    const filtered = q ? pool.filter((p) => petSearchText(p).includes(q)) : pool;
    const total = filtered.length;
    const pets = pageSize ? filtered.slice((page - 1) * pageSize, page * pageSize) : filtered;
    const hasMore = pageSize ? page * pageSize < total : false;

    return jsonOk({
      pets,
      total,
      activeCount: activeList.length,
      archivedCount: archivedList.length,
      page,
      pageSize: pageSize ?? total,
      hasMore,
    });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = createPetSchema.extend({ profile: corePetProfileSchema.optional() }).parse(await request.json());
    const pet = await prisma.pet.create({
      data: {
        ownerId: user.id,
        slug: makeSlug(input.name),
        name: input.name,
        species: input.species,
        birthApprox: input.birthApprox,
        profile: profileAliases(input.profile ?? {}) as Prisma.InputJsonValue,
        publicPrefs: (input.publicPrefs ?? { isPublic: false, showAvatar: true }) as Prisma.InputJsonValue,
      },
    });
    return jsonOk({ pet }, { status: 201 });
  } catch (error) {
    return handleError(error);
  }
}
