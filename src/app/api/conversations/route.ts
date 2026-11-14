import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationServices } from "@/server/conversation/runtime";

const inputSchema = z.object({ orderId: z.string().min(1).optional() }).default({});
export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = inputSchema.parse(await request.json().catch(() => ({})));
    const state = await conversationServices.getOrCreateConversation(user.id, input.orderId);
    // Keep the existing create endpoint contract for callers; the returned
    // conversation may be an existing owner-scoped session when one exists.
    return jsonOk({ conversation: state }, { status: 201 });
  } catch (error) { return handleError(error); }
}

export async function GET() {
  try {
    const user = await requireCurrentUser();
    const conversation = await conversationServices.readLatestConversation(user.id);
    if (!conversation) return jsonOk({ conversation: null, messages: [] });
    const messages = await conversationServices.readConversationHistory(conversation.conversationId, user.id);
    return jsonOk({ conversation, messages });
  } catch (error) { return handleError(error); }
}

