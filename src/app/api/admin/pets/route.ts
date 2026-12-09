import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { recordAdminAction } from "@/server/admin/audit";
import { adminPetsListSchema, listAdminPets } from "@/server/admin/pets-users";

export async function GET(request: Request) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const input = adminPetsListSchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    const data = await listAdminPets(input);
    await recordAdminAction({ adminId: admin.id, action: "PET_LIST_VIEW", targetType: "Pet", targetId: "list" });
    return jsonOk(data, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
