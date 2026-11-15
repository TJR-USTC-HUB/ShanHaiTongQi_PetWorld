import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { setPetAvatar } from "@/server/pets/avatar";

const inputSchema = z.object({ mediaId: z.string().trim().min(1) }).strict();

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    return jsonOk({ pet: await setPetAvatar(user.id, id, input.mediaId) });
  } catch (error) { return handleError(error); }
}
