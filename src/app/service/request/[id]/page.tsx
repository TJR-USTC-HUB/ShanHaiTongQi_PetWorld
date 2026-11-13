import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function RequestPage() { return <PageShell title="照护方案" eyebrow="AI 生成的内容都要由主人确认"><Card><EmptyState title="还没有照护方案" description="生成后，每条任务都会显示可追溯的出处。" /></Card></PageShell>; }
