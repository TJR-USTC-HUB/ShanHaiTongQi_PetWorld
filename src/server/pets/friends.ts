import type { Prisma, PrismaClient, PetFriend } from "@prisma/client";

export function normalizePetPair(firstPetId: string, secondPetId: string) {
  if (firstPetId === secondPetId) throw new Error("宠友关系不能指向同一只宠物");
  return firstPetId < secondPetId ? [firstPetId, secondPetId] as const : [secondPetId, firstPetId] as const;
}

export async function createPetFriend(client: Prisma.TransactionClient | PrismaClient, input: { petId: string; otherPetId: string; requestedBy: string }): Promise<PetFriend> {
  const [petIdLow, petIdHigh] = normalizePetPair(input.petId, input.otherPetId);
  return client.petFriend.create({ data: { petIdLow, petIdHigh, requestedBy: input.requestedBy } });
}
