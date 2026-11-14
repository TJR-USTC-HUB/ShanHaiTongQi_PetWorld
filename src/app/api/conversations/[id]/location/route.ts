import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationServices } from "@/server/conversation/runtime";

// The client sends only a server-recognized preset/reference, never a raw
// address. A browser GPS sample can be exchanged for a reference by the A
// location service before this endpoint is called.
const inputSchema = z.object({ serviceAddressRef: z.string().trim().min(1).max(120), foodLocationRef: z.string().trim().min(1).max(120).optional(), district: z.string().trim().min(1).max(80).optional() }).strict();
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    const conversation = await conversationServices.setServiceLocation({ conversationId: id, actorId: user.id, ...input });
    return jsonOk({ conversation });
  } catch (error) { return handleError(error); }
}

