import { handleError } from "@/app/api/_utils";
import { privateFileResponse } from "@/app/api/admin/_private-file";
import { requireAdmin } from "@/server/admin/auth";
import { readAdminEvidencePreview } from "@/server/admin/private-files";

export async function GET(_request: Request, context: { params: Promise<{ id: string; evidenceId: string }> }) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const { id, evidenceId } = await context.params;
    return privateFileResponse(await readAdminEvidencePreview(id, evidenceId, admin.id));
  } catch (error) { return handleError(error); }
}
