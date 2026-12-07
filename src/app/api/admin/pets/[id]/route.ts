import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { recordAdminAction } from "@/server/admin/audit";
import { deleteAdminPet, patchAdminPet, readAdminPet } from "@/server/admin/pets-users";

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const { id } = await context.params;
    const data = await readAdminPet(id);
    await recordAdminAction({ adminId: admin.id, action: "PET_DETAIL_VIEW", targetType: "Pet", targetId: id });
    return jsonOk(data, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
export async function PATCH(request: Request, context: Context) {
  try { const admin = await requireAdmin(["SUPPORT", "SUPER"]); return jsonOk(await patchAdminPet(admin.id, (await context.params).id, request)); }
  catch (error) { return handleError(error); }
}
export async function DELETE(request: Request, context: Context) {
  try { const admin = await requireAdmin(["SUPER"]); return jsonOk(await deleteAdminPet(admin.id, (await context.params).id, request)); }
  catch (error) { return handleError(error); }
}
