import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getConversationRuntime, getConversationServices } from "@/server/agent/runtime";

const messageSchema = z.object({ messageId: z.string().min(1).max(200), message: z.string().trim().min(1).max(10_000) }).strict();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = messageSchema.parse(await request.json());
    const services = getConversationServices();
    await services.appendMessage({ sessionId: id, actorId: user.id, role: "user", text: input.message, clientMessageId: input.messageId });
    const response = await getConversationRuntime().respond({ conversationId: id, messageId: input.messageId, message: input.message }, user.id);
    await services.appendMessage({ sessionId: id, actorId: user.id, role: "assistant", text: response.text, card: response.cards, clientMessageId: `assistant:${input.messageId}` });
    return jsonOk({ response, conversation: await services.readConversation(id, user.id) });
  } catch (error) { return handleError(error); }
}
