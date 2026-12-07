import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { patchAdminUser } from "@/server/admin/pets-users";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const admin = await requireAdmin(["SUPPORT", "SUPER"]); return jsonOk(await patchAdminUser(admin.id, (await context.params).id, request)); }
  catch (error) { return handleError(error); }
}
