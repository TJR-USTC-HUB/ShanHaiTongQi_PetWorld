import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { recordAdminAction } from "@/server/admin/audit";
import { adminListSchema, listAdminUsers } from "@/server/admin/pets-users";

export async function GET(request: Request) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const data = await listAdminUsers(adminListSchema.parse(Object.fromEntries(new URL(request.url).searchParams)));
    await recordAdminAction({ adminId: admin.id, action: "USER_LIST_VIEW", targetType: "User", targetId: "list" });
    return jsonOk(data, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
