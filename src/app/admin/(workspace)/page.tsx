import { redirect } from "next/navigation";
import { getCurrentAdmin } from "@/server/admin/auth";

export default async function AdminHome() {
  const admin = await getCurrentAdmin();
  redirect(admin?.role === "SUPER" ? "/admin/metrics" : admin?.role === "SUPPORT" ? "/admin/complaints" : "/admin/reviews");
}
