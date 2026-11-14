import { prisma } from "@/server/db";
import type { SourceRef } from "@/lib/schemas";

const publicPetKeys = ["id", "slug", "name", "species", "birthApprox", "avatarUrl", "publicBio", "publicPersonality", "publicDiet", "publicCareNotes"] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export type PublicPetView = {
  id: string;
  slug: string;
  name: string;
  species: string;
  birthApprox: string | null;
  avatarUrl: string | null;
  publicBio: string | null;
  publicPersonality: string | null;
  publicDiet: string | null;
  publicCareNotes: string | null;
};

export type PetBasic = { id: string; name: string; species: string };

/** Shared pet-domain lookup for other modules; returns only routing-safe fields. */
export async function getPetBasic(petId: string): Promise<PetBasic | null> {
  return prisma.pet.findUnique({ where: { id: petId }, select: { id: true, name: true, species: true } });
}

/** Validate a care-plan source inside the pet domain so service code does not query pet tables directly. */
export async function validatePetSource(petId: string, sourceRef: SourceRef): Promise<boolean> {
  if (sourceRef.kind === "general_guidance") return true;
  if (sourceRef.kind === "care_entry") {
    return Boolean(sourceRef.recordId && await prisma.careEntry.findFirst({ where: { id: sourceRef.recordId, petId }, select: { id: true } }));
  }
  const pet = await prisma.pet.findUnique({ where: { id: petId }, select: { profile: true, birthApprox: true, species: true } });
  if (!pet) return false;
  const profile = asRecord(pet.profile);
  const path = sourceRef.path.replace(/^pet\.profile\./, "");
  if (path === "species") return Boolean(pet.species);
  if (path === "birthApprox") return Boolean(pet.birthApprox);
  const value = profile[path];
  return typeof value === "string" && value.trim().length > 0;
}

export async function getPublicPetsByIds(petIds: string[], ownerId?: string): Promise<PublicPetView[]> {
  if (!petIds.length) return [];
  const pets = await prisma.pet.findMany({ where: { id: { in: petIds }, ...(ownerId ? { ownerId } : {}) }, select: { id: true, slug: true } });
  const views = await Promise.all(pets.map((pet) => getPublicPet(pet.slug)));
  return views.filter((pet): pet is PublicPetView => Boolean(pet));
}

export async function listOwnedPublicPets(ownerId: string): Promise<PublicPetView[]> {
  const pets = await prisma.pet.findMany({ where: { ownerId }, select: { id: true, slug: true } });
  const views = await Promise.all(pets.map((pet) => getPublicPet(pet.slug)));
  return views.filter((pet): pet is PublicPetView => Boolean(pet));
}

/** 独立公开查询：只组装白名单 DTO，不把完整 Pet/profile 发给调用方。 */
export async function getPublicPet(slug: string): Promise<PublicPetView | null> {
  const pet = await prisma.pet.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, species: true, birthApprox: true, profile: true, publicPrefs: true },
  });
  if (!pet) return null;
  const prefs = asRecord(pet.publicPrefs);
  if (prefs.isPublic !== true) return null;
  const profile = asRecord(pet.profile);
  const result: PublicPetView = {
    id: pet.id,
    slug: pet.slug,
    name: pet.name,
    species: pet.species,
    birthApprox: prefs.showBirthApprox === true ? pet.birthApprox : null,
    avatarUrl: prefs.showAvatar === true && typeof profile.avatarUrl === "string" ? profile.avatarUrl : null,
    publicBio: prefs.showBio === true && typeof profile.bio === "string" ? profile.bio : null,
    publicPersonality: prefs.showPersonality === true && typeof profile.personality === "string" ? profile.personality : null,
    publicDiet: prefs.showDiet === true && typeof profile.diet === "string" ? profile.diet : null,
    publicCareNotes: prefs.showCareNotes === true && typeof profile.careNotes === "string" ? profile.careNotes : null,
  };
  return Object.fromEntries(publicPetKeys.map((key) => [key, result[key]])) as PublicPetView;
}

export type PetCareContext = {
  petId: string;
  name: string;
  species: string;
  birthApprox: string | null;
  profile: {
    personality: string | null;
    diet: string | null;
    careNotes: string | null;
    address?: string;
    door?: string;
    phone?: string;
  };
  bookingId?: string;
  authorizationScopes?: string[];
};

/** 返回服务/AI 可用的最小私有上下文；主人可读，已接受订单的照护者只读订单授权字段。 */
export async function getPetCareContext(petId: string, viewerUserId: string | null | undefined, bookingId?: string): Promise<PetCareContext | null> {
  if (!viewerUserId) return null;
  const pet = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true, ownerId: true, name: true, species: true, birthApprox: true, profile: true } });
  if (!pet) return null;
  const profile = asRecord(pet.profile);
  const ownerContext: PetCareContext = {
    petId: pet.id,
    name: pet.name,
    species: pet.species,
    birthApprox: pet.birthApprox,
    profile: {
      personality: typeof profile.personality === "string" ? profile.personality : null,
      diet: typeof profile.diet === "string" ? profile.diet : null,
      careNotes: typeof profile.careNotes === "string" ? profile.careNotes : null,
    },
  };
  if (pet.ownerId === viewerUserId) return ownerContext;
  if (!bookingId) return null;
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, select: { id: true, ownerId: true, providerId: true, petId: true, status: true, authorizedScopes: true } });
  if (!booking || booking.petId !== petId || booking.ownerId !== pet.ownerId || !["confirmed", "in_service", "completed"].includes(booking.status)) return null;
  const provider = await prisma.providerProfile.findFirst({ where: { id: booking.providerId, userId: viewerUserId, status: "approved" }, select: { id: true } });
  if (!provider) return null;
  const scopes = booking.authorizedScopes;
  const authorizedProfile: PetCareContext["profile"] = { personality: null, diet: null, careNotes: null };
  if (scopes.includes("pet_profile")) {
    authorizedProfile.personality = ownerContext.profile.personality;
    authorizedProfile.diet = ownerContext.profile.diet;
    authorizedProfile.careNotes = ownerContext.profile.careNotes;
  }
  for (const scope of ["address", "door", "phone"] as const) if (scopes.includes(scope) && typeof profile[scope] === "string") authorizedProfile[scope] = profile[scope] as string;
  await prisma.auditLog.create({ data: { actorId: viewerUserId, action: "read_authorized_pet_context", resourceType: "Booking", resourceId: booking.id, metadata: { petId, scopes } } });
  return { ...ownerContext, birthApprox: scopes.includes("pet_profile") ? ownerContext.birthApprox : null, profile: authorizedProfile, bookingId: booking.id, authorizationScopes: scopes };
}

export async function listPetTimeline(petId: string, viewerUserId: string) {
  const pet = await prisma.pet.findFirst({ where: { id: petId, ownerId: viewerUserId }, select: { id: true } });
  if (!pet) return null;
  return prisma.petEvent.findMany({ where: { petId, visibility: "PRIVATE" }, orderBy: { occurredAt: "desc" } });
}
