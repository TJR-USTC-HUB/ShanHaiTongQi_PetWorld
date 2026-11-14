import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getConversationServices } from "@/server/agent/runtime";
import { prisma } from "@/server/db";

const createSchema = z.object({ orderId: z.string().min(1).optional() }).strict();

export async function GET() {
  try {
    const user = await requireCurrentUser();
    const sessions = await prisma.agentSession.findMany({ where: { ownerId: user.id }, orderBy: { updatedAt: "desc" }, select: { id: true, phase: true, orderId: true, revision: true, createdAt: true, updatedAt: true } });
    return jsonOk({ conversations: sessions });
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = createSchema.parse(await request.json().catch(() => ({})));
    const state = await getConversationServices().createConversation(user.id, input.orderId);
    return jsonOk({ conversation: state, history: [] }, { status: 201 });
  } catch (error) { return handleError(error); }
}
