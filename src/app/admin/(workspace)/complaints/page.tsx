import { ComplaintsList } from "@/components/admin/Complaints";
export default async function AdminComplaintsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) { const { tab, q } = await searchParams; return <ComplaintsList initialTab={tab === "issues" ? "issues" : "complaints"} initialQuery={q?.slice(0, 80) ?? ""} />; }
