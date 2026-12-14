import { redirect } from "next/navigation";
import { PageShell } from "@/components/layout/PageShell";
import { DemoDirector } from "@/components/demo/DemoDirector";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { visionVerificationEnabled } from "@/server/ai/vision";
import { isDemoPassEnabled } from "@/server/demo-runtime";

export default async function DemoPage() {
  if (!(await isDemoPassEnabled())) redirect("/mobile?view=publish");
  const user = await getCurrentUser();
  if (!user || user.role !== "ADMIN") redirect("/mobile?view=publish");
  let database = "不可用";
  try { await prisma.$queryRaw`SELECT 1`; database = "ok"; } catch { database = "错误"; }
  return <PageShell title="演示准备" eyebrow="只在演示放行开启且管理员登录时可见"><DemoDirector database={database} model={{ mode: process.env.AI_MODE === "real" ? "模型" : "规则", configured: Boolean(process.env.AI_API_KEY || process.env.DEEPSEEK_API_KEY), model: process.env.AI_MODEL ?? process.env.DEEPSEEK_MODEL ?? null }} https={process.env.NODE_ENV === "production"} vision={{ enabled: visionVerificationEnabled(), keyConfigured: Boolean(process.env.OPENDEV_API_KEY?.trim()), mode: process.env.AI_MODE === "fake" ? "fake" : "real" }} /></PageShell>;
}
