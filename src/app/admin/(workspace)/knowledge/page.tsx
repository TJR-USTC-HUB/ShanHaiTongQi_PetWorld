import { redirect } from "next/navigation";
import { AdminKnowledge } from "@/components/admin/AdminKnowledge";
import { getCurrentAdmin } from "@/server/admin/auth";

export default async function AdminKnowledgePage() {
  const admin = await getCurrentAdmin();
  if (!admin || (admin.role !== "REVIEWER" && admin.role !== "SUPER")) redirect("/admin");
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">知识库与兽医审核</p><h1>知识库审核</h1><p className="admin-muted">兽医用「审核员」账号在这里审核知识卡片、处理知识缺口、审核模型回答。卡片目录经统一接口读取，默认可接本库 PostgreSQL，也可切换为外部知识库（环境变量 KNOWLEDGE_CATALOG_BACKEND）。信号与回答审核仍写本库；审核过的回答可导出训练数据（pnpm training:export）。</p></div></div><AdminKnowledge /></>;
}
