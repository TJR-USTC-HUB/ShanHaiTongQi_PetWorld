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
    const state = await conversationServices.createConversation(user.id, input.orderId);
    return jsonOk({ conversation: state }, { status: 201 });
  } catch (error) { return handleError(error); }
}

