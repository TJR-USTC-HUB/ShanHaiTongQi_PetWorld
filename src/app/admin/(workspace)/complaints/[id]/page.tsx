import { ComplaintDetail } from "@/components/admin/Complaints";
import { requireAdmin } from "@/server/admin/auth";
export default async function AdminComplaintDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, admin] = await Promise.all([params, requireAdmin(["SUPPORT", "SUPER"])]);
  return <ComplaintDetail id={id} demoAdmin={process.env.DEMO_MODE === "true" && admin.role === "SUPER"} />;
}
