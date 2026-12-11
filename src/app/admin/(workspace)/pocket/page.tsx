import { requireAdmin } from "@/server/admin/auth";
import { AdminCompanion } from "@/components/admin/AdminCompanion";

export const dynamic = "force-dynamic";

export default async function PocketCompanionPage() {
  // Real SUPER-only domain page; requireAdmin throws 403 for non-SUPER roles.
  await requireAdmin(["SUPER"]);
  return <AdminCompanion />;
}
