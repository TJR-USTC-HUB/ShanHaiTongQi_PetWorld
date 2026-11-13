import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function BookingPage() { return <PageShell title="预约详情" eyebrow="状态变化会真实保存"><Card><EmptyState title="还没有预约" description="确认照护方案后，预约进度会显示在这里。" /></Card></PageShell>; }
