import { handleError } from "@/app/api/_utils";
import { privateFileResponse } from "@/app/api/admin/_private-file";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminComplaintImage } from "@/server/admin/private-files";

export async function GET(_request: Request, context: { params: Promise<{ id: string; mediaId: string }> }) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const { id, mediaId } = await context.params;
    return privateFileResponse(await readAdminComplaintImage(id, mediaId, admin.id));
  } catch (error) { return handleError(error); }
}
