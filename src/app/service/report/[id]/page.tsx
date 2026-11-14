import { PageShell } from "@/components/layout/PageShell";
import { ServiceReportView } from "@/components/service/ServiceReportView";
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <PageShell title="服务报告" eyebrow="照护者确认后，宠主才能看到"><ServiceReportView id={id} /></PageShell>; }
