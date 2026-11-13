import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function ReportPage() { return <PageShell title="服务报告" eyebrow="照护者确认后，宠主才能看到"><Card><EmptyState title="还没有服务报告" description="报告只根据实际勾选、备注和照片生成。" /></Card></PageShell>; }
