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

export async function canReadBooking(userId: string, bookingId: string) {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, select: { ownerId: true, providerId: true } });
  if (!booking) return false;
  if (booking.ownerId === userId) return true;
  const provider = await prisma.providerProfile.findFirst({ where: { id: booking.providerId, userId }, select: { id: true } });
  return Boolean(provider);
}

export async function canReadConversation(userId: string, conversationId: string) {
  return Boolean(await prisma.conversationMember.findFirst({ where: { conversationId, userId, status: "active" }, select: { id: true } }));
}

export async function canContact(userA: string, userB: string) {
  if (userA === userB) return false;
  const block = await prisma.blockRelation.findFirst({ where: { OR: [{ blockerId: userA, blockedId: userB }, { blockerId: userB, blockedId: userA }] }, select: { id: true } });
  return !block;
}
