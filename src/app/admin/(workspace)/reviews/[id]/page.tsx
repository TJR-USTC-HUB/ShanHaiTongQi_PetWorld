import { ReviewDetail } from "@/components/admin/Reviews";
import { requireAdmin } from "@/server/admin/auth";
import { resolveDemoAdminProp } from "@/server/demo-runtime/admin-prop";
export default async function AdminReviewDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, admin] = await Promise.all([params, requireAdmin(["REVIEWER", "SUPER"])]);
  return <ReviewDetail id={id} demoReviewEnabled={await resolveDemoAdminProp(admin)} />;
}
