import { handleError } from "@/app/api/_utils";
import { privateFileResponse } from "@/app/api/admin/_private-file";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminPetAvatar } from "@/server/admin/private-files";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    return privateFileResponse(await readAdminPetAvatar((await context.params).id, admin.id));
  } catch (error) { return handleError(error); }
}
