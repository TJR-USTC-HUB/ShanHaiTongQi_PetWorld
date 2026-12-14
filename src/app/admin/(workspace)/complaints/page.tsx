import { ComplaintsList } from "@/components/admin/Complaints";
import { requireAdmin } from "@/server/admin/auth";
import { resolveDemoAdminProp } from "@/server/demo-runtime/admin-prop";
export default async function AdminComplaintsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) {
  const [{ tab, q }, admin] = await Promise.all([searchParams, requireAdmin(["SUPPORT", "SUPER"])]);
  return <ComplaintsList initialTab={tab === "issues" ? "issues" : "complaints"} initialQuery={q?.slice(0, 80) ?? ""} demoAdmin={await resolveDemoAdminProp(admin)} />;
}
