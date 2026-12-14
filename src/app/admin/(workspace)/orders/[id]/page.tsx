import { AdminOrderWorkspace } from "@/components/admin/OrderWorkspace";
import { requireAdmin } from "@/server/admin/auth";
import { resolveDemoAdminProp } from "@/server/demo-runtime/admin-prop";
export default async function AdminOrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, admin] = await Promise.all([params, requireAdmin(["SUPPORT", "SUPER"])]);
  return <AdminOrderWorkspace id={id} demoAdmin={await resolveDemoAdminProp(admin)} />;
}
