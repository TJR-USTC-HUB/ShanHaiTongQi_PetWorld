import { prisma } from "@/server/db";
import { assertRuntimeAvailable } from "@/server/admin/managed-state";
import { AuthError } from "@/server/auth/session";
export { getPublicPet, getPetCareContext, listPetTimeline } from "@/server/pets/world";

export async function canReadPet(userId: string, petId: string) { return Boolean(await prisma.pet.findFirst({ where: { id: petId, ownerId: userId }, select: { id: true } })); }
export async function requirePetOwner(userId: string, petId: string) { const pet = await prisma.pet.findFirst({ where: { id: petId, ownerId: userId } }); if (!pet) throw new AuthError("FORBIDDEN", "你无权访问这只宠物"); await assertRuntimeAvailable("pets", pet.id); return pet; }
export function publicPetFields() { return ["id", "slug", "name", "species", "birthApprox", "avatarUrl", "publicBio", "publicPersonality", "publicDiet", "publicCareNotes"] as const; }

export async function canReadBooking(userId: string, bookingId: string) {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, select: { ownerId: true, providerId: true } });
  if (!booking) return false;
  if (booking.ownerId === userId) return true;
  const provider = await prisma.providerProfile.findFirst({ where: { id: booking.providerId, userId }, select: { id: true } });
  return Boolean(provider);
}
export async function canReadConversation(userId: string, conversationId: string) { return Boolean(await prisma.conversationMember.findFirst({ where: { conversationId, userId, status: "active" }, select: { id: true } })); }
export async function canContact(userA: string, userB: string) { if (userA === userB) return false; const block = await prisma.blockRelation.findFirst({ where: { OR: [{ blockerId: userA, blockedId: userB }, { blockerId: userB, blockedId: userA }] }, select: { id: true } }); return !block; }
