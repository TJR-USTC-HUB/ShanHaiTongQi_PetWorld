import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function Page() { return <PageShell title="我的" eyebrow="山海同栖"><Card><EmptyState title="我的还在准备中" description="账号、隐私授权和服务记录。" /></Card></PageShell>; }
