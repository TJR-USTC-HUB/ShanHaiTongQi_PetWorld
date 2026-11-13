import { prisma } from "@/server/db";
import { AuthError } from "@/server/auth/session";
export async function canReadPet(userId: string, petId: string) { return Boolean(await prisma.pet.findFirst({ where: { id: petId, ownerId: userId }, select: { id: true } })); }
export async function requirePetOwner(userId: string, petId: string) { const pet = await prisma.pet.findFirst({ where: { id: petId, ownerId: userId } }); if (!pet) throw new AuthError("FORBIDDEN", "你无权访问这只宠物"); return pet; }
export async function getPublicPet(slug: string) {
  const pet = await prisma.pet.findUnique({ where: { slug } }); if (!pet) return null;
  const prefs = (pet.publicPrefs ?? {}) as Record<string, unknown>; const profile = (pet.profile ?? {}) as Record<string, unknown>;
  return { id: pet.id, slug: pet.slug, name: pet.name, species: pet.species, birthApprox: prefs.showBirthApprox === true ? pet.birthApprox : null, avatarUrl: prefs.showAvatar === false ? null : (typeof profile.avatarUrl === "string" ? profile.avatarUrl : null), publicBio: prefs.showBio === true && typeof profile.bio === "string" ? profile.bio : null };
}
export function publicPetFields() { return ["id", "slug", "name", "species", "birthApprox", "avatarUrl", "publicBio"] as const; }
