import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function Page() { return <PageShell title="同城活动" eyebrow="山海同栖"><Card><EmptyState title="同城活动还在准备中" description="报名后才能进入活动群，退报名会立即失去权限。" /></Card></PageShell>; }
