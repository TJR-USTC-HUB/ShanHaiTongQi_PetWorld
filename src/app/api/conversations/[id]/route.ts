import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationServices } from "@/server/conversation/runtime";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const [conversation, messages] = await Promise.all([
      conversationServices.readConversation(id, user.id),
      conversationServices.readConversationHistory(id, user.id),
    ]);
    return jsonOk({ conversation, messages });
  } catch (error) { return handleError(error); }
}

