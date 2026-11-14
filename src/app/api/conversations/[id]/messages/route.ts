import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationService, conversationServices } from "@/server/conversation/runtime";

const inputSchema = z.object({ messageId: z.string().min(1).max(120), message: z.string().trim().min(1).max(10_000) }).strict();
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    const response = await conversationService.respond({ conversationId: id, messageId: input.messageId, message: input.message }, user.id);
    await conversationServices.appendMessage({ sessionId: id, actorId: user.id, role: "user", text: input.message, clientMessageId: input.messageId });
    await conversationServices.appendMessage({ sessionId: id, actorId: user.id, role: "assistant", text: response.text, card: response.cards, clientMessageId: `assistant:${input.messageId}` });
    return jsonOk({ response });
  } catch (error) { return handleError(error); }
}

