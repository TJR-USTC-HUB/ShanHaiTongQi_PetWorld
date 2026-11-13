import { NextRequest } from "next/server";
import { jsonOk, jsonError, handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { requirePetOwner } from "@/server/pets/permissions";
import { storeImage } from "@/server/media";
export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const form = await request.formData();
    const file = form.get("file"); const petId = String(form.get("petId") ?? "");
    if (!(file instanceof File) || !petId) return jsonError("INVALID_INPUT", "请提供图片和宠物", 400);
    await requirePetOwner(user.id, petId);
    const media = await storeImage({ buffer: Buffer.from(await file.arrayBuffer()), mimeType: file.type, ownerId: user.id, petId });
    return jsonOk({ media }, { status: 201 });
  } catch (error) { return handleError(error); }
}
