import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationServices } from "@/server/conversation/runtime";

const inputSchema = z.object({
  petId: z.string().min(1).max(200),
  messageId: z.string().min(1).max(120),
  message: z.string().trim().min(1).max(1200),
}).strict();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    return jsonOk(await conversationServices.proposePetProfileUpdate({ conversationId: id, ...input }, user.id), { status: 201 });
  } catch (error) { return handleError(error); }
}
