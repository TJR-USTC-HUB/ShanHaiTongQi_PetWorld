import { requireAdmin } from "@/server/admin/auth";
import { AdminUsers } from "@/components/admin/AdminUsers";

export default async function UsersPage() {
  await requireAdmin(["SUPPORT", "SUPER"]);
  return <AdminUsers />;
}
