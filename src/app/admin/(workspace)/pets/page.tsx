import { requireAdmin } from "@/server/admin/auth";
import { AdminPets } from "@/components/admin/AdminPets";

export default async function PetsPage() {
  const admin = await requireAdmin(["SUPPORT", "SUPER"]);
  return <AdminPets canDelete={admin.role === "SUPER"} />;
}
