import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function Page() { return <PageShell title="公开宠物主页" eyebrow="山海同栖"><Card><EmptyState title="公开宠物主页还在准备中" description="这里只展示主人主动公开的白名单字段。" /></Card></PageShell>; }
