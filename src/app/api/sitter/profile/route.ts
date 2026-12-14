import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { updateSitterFreeProfile } from "@/server/providers";

/** Free-save sitter profile fields (no review queue / status change). */
const freeSchema = z.object({
  businessName: z.string().trim().min(1).max(80).optional(),
  bio: z.string().trim().min(1).max(2000).optional(),
  species: z.array(z.string().trim().min(1)).min(1).optional(),
  experienceDocumentIds: z.array(z.string().min(1)).max(8).optional(),
}).refine(
  (value) => value.businessName != null || value.bio != null || value.species != null || (value.experienceDocumentIds?.length ?? 0) > 0,
  { message: "请至少填写一项可保存的资料" },
);

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = freeSchema.parse(await request.json());
    const profile = await updateSitterFreeProfile({ userId: user.id, ...input });
    return jsonOk({
      profile: {
        id: profile.id,
        status: profile.status,
        isListed: profile.isListed,
        businessName: profile.businessName,
        bio: profile.bio,
        species: profile.species,
      },
    });
  } catch (error) {
    return handleError(error);
  }
}
