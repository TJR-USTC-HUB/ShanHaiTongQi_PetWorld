import { requireAdmin } from "@/server/admin/auth";
import { AdminOrdersList } from "@/components/admin/Orders";
export default async function AdminOrdersPage() {
  const { role } = await requireAdmin(["SUPPORT", "SUPER"]);
  return <AdminOrdersList canManage={role === "SUPER"} />;
}
