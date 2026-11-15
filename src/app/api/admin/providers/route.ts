import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { listAdminProviders } from "@/server/providers";

export async function GET() {
  try {
    await requireAdmin(["REVIEWER", "SUPER"]);
    const result = await listAdminProviders();
    return jsonOk(result);
  } catch (error) { return handleError(error); }
}
