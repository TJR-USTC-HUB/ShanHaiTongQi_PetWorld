import { redirect } from "next/navigation";
import { AdminShell } from "@/components/admin/AdminShell";
import { getCurrentAdmin } from "@/server/admin/auth";
import { getDemoRuntimeView } from "@/server/demo-runtime";
import "@/components/admin/admin.css";

export default async function AdminWorkspaceLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const admin = await getCurrentAdmin();
  if (!admin) redirect("/admin/login");
  const demoRuntime = await getDemoRuntimeView(admin);
  return <AdminShell admin={admin} demoRuntime={demoRuntime}>{children}</AdminShell>;
}
