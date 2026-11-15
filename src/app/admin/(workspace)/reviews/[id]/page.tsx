import { ReviewDetail } from "@/components/admin/Reviews";
import { requireAdmin } from "@/server/admin/auth";
export default async function AdminReviewDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, admin] = await Promise.all([params, requireAdmin(["REVIEWER", "SUPER"])]);
  return <ReviewDetail id={id} demoReviewEnabled={process.env.DEMO_MODE === "true" && admin.role === "SUPER"} />;
}
