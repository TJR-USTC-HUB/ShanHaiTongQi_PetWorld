import { AdminOrderWorkspace } from "@/components/admin/OrderWorkspace";
import { requireAdmin } from "@/server/admin/auth";
export default async function AdminOrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, admin] = await Promise.all([params, requireAdmin(["SUPPORT", "SUPER"])]);
  return <AdminOrderWorkspace id={id} demoAdmin={process.env.DEMO_MODE === "true" && admin.role === "SUPER"} />;
}
