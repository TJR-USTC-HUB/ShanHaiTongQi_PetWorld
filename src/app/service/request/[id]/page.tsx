import { PageShell } from "@/components/layout/PageShell";
import { CarePlanEditor } from "@/components/service/CarePlanEditor";
export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <PageShell title="照护方案" eyebrow="AI 生成的内容都要由主人确认"><CarePlanEditor id={id} /></PageShell>; }
