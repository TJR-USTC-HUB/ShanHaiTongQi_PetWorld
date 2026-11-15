import { handleError } from "@/app/api/_utils";
import { privateFileResponse } from "@/app/api/admin/_private-file";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminProviderDocument } from "@/server/admin/private-files";

export async function GET(_request: Request, context: { params: Promise<{ id: string; documentId: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id, documentId } = await context.params;
    return privateFileResponse(await readAdminProviderDocument(id, documentId, admin.id));
  } catch (error) { return handleError(error); }
}
