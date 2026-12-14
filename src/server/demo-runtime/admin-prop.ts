import type { AdminIdentity } from "@/server/admin/auth";
import { isDemoPassForAdmin } from "./index";

/** Server-page helper: pass demoAdmin / demoReviewEnabled into client panels. */
export async function resolveDemoAdminProp(admin: AdminIdentity): Promise<boolean> {
  return isDemoPassForAdmin(admin.id);
}
