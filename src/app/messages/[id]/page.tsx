import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function Page() { return <PageShell title="会话" eyebrow="山海同栖"><Card><EmptyState title="会话还在准备中" description="只有会话成员可以读写消息。" /></Card></PageShell>; }
