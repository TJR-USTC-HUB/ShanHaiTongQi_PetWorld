import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getConversationServices } from "@/server/agent/runtime";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const services = getConversationServices();
    const [conversation, history] = await Promise.all([services.readConversation(id, user.id), services.readConversationHistory(id, user.id)]);
    return jsonOk({ conversation, history });
  } catch (error) { return handleError(error); }
}
