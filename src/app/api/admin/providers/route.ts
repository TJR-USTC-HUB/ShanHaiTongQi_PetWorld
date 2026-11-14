import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { listAdminProviders } from "@/server/providers";

export async function GET() {
  try {
    const user = await requireCurrentUser();
    if (user.role !== "ADMIN") return jsonError("FORBIDDEN", "只有管理员可以查看审核列表", 403);
    const result = await listAdminProviders();
    return jsonOk(result);
  } catch (error) { return handleError(error); }
}
