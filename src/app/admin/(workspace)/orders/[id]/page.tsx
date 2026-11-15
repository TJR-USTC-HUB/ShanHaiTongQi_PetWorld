import { AdminOrderDetail } from "@/components/admin/Orders";
import { requireAdmin } from "@/server/admin/auth";
export default async function AdminOrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, admin] = await Promise.all([params, requireAdmin(["SUPPORT", "SUPER"])]);
  return <AdminOrderDetail id={id} demoAdmin={process.env.DEMO_MODE === "true" && admin.role === "SUPER"} />;
}
