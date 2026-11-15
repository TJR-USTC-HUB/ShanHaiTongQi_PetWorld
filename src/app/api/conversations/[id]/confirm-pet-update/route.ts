import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationServices } from "@/server/conversation/runtime";

const inputSchema = z.object({ draftId: z.string().min(1).max(120), revision: z.number().int().positive() }).strict();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    return jsonOk(await conversationServices.confirmPetProfileUpdate({ conversationId: id, ...input }, user.id));
  } catch (error) { return handleError(error); }
}
