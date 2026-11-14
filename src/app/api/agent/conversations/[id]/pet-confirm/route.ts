import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getConversationRuntime } from "@/server/agent/runtime";

const inputSchema = z.object({ draftId: z.string().min(1), draftRevision: z.number().int().positive() }).strict();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    const result = await getConversationRuntime().confirmPet({ conversationId: id, ...input }, user.id);
    return jsonOk(result, { status: 201 });
  } catch (error) { return handleError(error); }
}
