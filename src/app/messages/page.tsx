import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function Page() { return <PageShell title="消息" eyebrow="山海同栖"><Card><EmptyState title="消息还在准备中" description="私信和群聊使用数据库持久化与轮询。" /></Card></PageShell>; }
