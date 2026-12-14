import { requireAdmin } from "@/server/admin/auth";
import { ReviewsList } from "@/components/admin/Reviews";

export default async function AdminReviewsPage() {
  const { role } = await requireAdmin(["REVIEWER", "SUPPORT", "SUPER"]);
  return (
    <ReviewsList
      canManage={role === "SUPER"}
      canDecide={role === "REVIEWER" || role === "SUPER"}
    />
  );
}
