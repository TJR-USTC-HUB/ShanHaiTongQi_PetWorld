import { Suspense } from "react";
import { AdminLogin } from "@/components/admin/AdminLogin";
import "@/components/admin/admin.css";

export default function AdminLoginPage() { return <Suspense fallback={<main className="admin-login-page">正在打开登录页…</main>}><AdminLogin /></Suspense>; }
