import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { setProviderListed } from "@/server/providers";

const listedSchema = z.object({ isListed: z.boolean() });

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    if (user.role !== "ADMIN") return jsonError("FORBIDDEN", "只有管理员可以上下架服务方", 403);
    const { isListed } = listedSchema.parse(await request.json());
    const { id } = await context.params;
    const profile = await setProviderListed(id, isListed);
    return jsonOk({ provider: { id: profile.id, isListed: profile.isListed } });
  } catch (error) { return handleError(error); }
}
