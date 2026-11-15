import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationServices } from "@/server/conversation/runtime";
import { quickRepliesForState } from "@/server/agent/question-flow";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const [conversation, messages] = await Promise.all([
      conversationServices.readConversation(id, user.id),
      conversationServices.readConversationHistory(id, user.id),
    ]);
    return jsonOk({ conversation, messages, quickReplies: quickRepliesForState(conversation) ?? null });
  } catch (error) { return handleError(error); }
}

