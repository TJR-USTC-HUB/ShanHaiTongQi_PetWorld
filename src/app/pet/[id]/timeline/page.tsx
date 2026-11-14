import { PageShell } from "@/components/layout/PageShell";
import { TimelineList } from "@/components/pets/TimelineList";
export default async function TimelinePage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <PageShell title="生活时间线" eyebrow="确认的生活事件会回到这里"><TimelineList id={id} /></PageShell>; }
