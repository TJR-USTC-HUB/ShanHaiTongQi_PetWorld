import type { Conversation, PrismaClient } from "@prisma/client";

function directKey(firstUserId: string, secondUserId: string) {
  if (firstUserId === secondUserId) throw new Error("私信不能发给自己");
  return firstUserId < secondUserId ? `${firstUserId}:${secondUserId}` : `${secondUserId}:${firstUserId}`;
}

export async function ensureDirectConversation(client: PrismaClient, firstUserId: string, secondUserId: string): Promise<Conversation> {
  const key = directKey(firstUserId, secondUserId);
  const existing = await client.conversation.findUnique({ where: { directKey: key } });
  if (existing) return existing;
  try {
    return await client.$transaction(async (tx) => {
      const low = firstUserId < secondUserId ? firstUserId : secondUserId;
      const high = firstUserId < secondUserId ? secondUserId : firstUserId;
      const conversation = await tx.conversation.create({ data: { type: "direct", directKey: key, directUserLow: low, directUserHigh: high } });
      await tx.conversationMember.createMany({ data: [{ conversationId: conversation.id, userId: firstUserId }, { conversationId: conversation.id, userId: secondUserId }] });
      return conversation;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      const raced = await client.conversation.findUnique({ where: { directKey: key } });
      if (raced) return raced;
    }
    throw error;
  }
}
