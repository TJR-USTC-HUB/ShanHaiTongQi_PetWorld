import { prisma } from "@/server/db";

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
  };
};

/** 返回服务/AI 可用的最小私有上下文；未登录或非主人不能读取。 */
export async function getPetCareContext(petId: string, viewerUserId: string | null | undefined): Promise<PetCareContext | null> {
  if (!viewerUserId) return null;
  const pet = await prisma.pet.findFirst({ where: { id: petId, ownerId: viewerUserId }, select: { id: true, name: true, species: true, birthApprox: true, profile: true } });
  if (!pet) return null;
  const profile = asRecord(pet.profile);
  return {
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
}

export async function listPetTimeline(petId: string, viewerUserId: string) {
  const pet = await prisma.pet.findFirst({ where: { id: petId, ownerId: viewerUserId }, select: { id: true } });
  if (!pet) return null;
  return prisma.petEvent.findMany({ where: { petId, visibility: "PRIVATE" }, orderBy: { occurredAt: "desc" } });
}
