import { requireAdmin } from "@/server/admin/auth";
import { AdminDataManager } from "@/components/admin/AdminDataManager";

export default async function DataPage() {
  const admin = await requireAdmin(["SUPER"]);
  return <AdminDataManager role={admin.role} />;
}
