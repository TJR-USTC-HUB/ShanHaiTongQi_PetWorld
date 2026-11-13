import type { Prisma, PrismaClient, PetEvent, PetEventType, Visibility } from "@prisma/client";
export type PetEventInput = { petId: string; type: PetEventType; refType: string; refId: string; occurredAt?: Date; visibility?: Visibility };
export async function recordPetEvent(client: Prisma.TransactionClient | PrismaClient, input: PetEventInput): Promise<PetEvent> {
  return client.petEvent.upsert({ where: { petId_type_refType_refId: { petId: input.petId, type: input.type, refType: input.refType, refId: input.refId } }, create: { ...input, occurredAt: input.occurredAt ?? new Date(), visibility: input.visibility ?? "PRIVATE" }, update: {} });
}
