import { ComplaintDetail } from "@/components/admin/Complaints";
export default async function AdminComplaintDetailPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <ComplaintDetail id={id} />; }
