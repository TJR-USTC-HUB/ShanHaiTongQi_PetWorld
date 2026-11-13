import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function ProfilePage() { return <PageShell title="宠物档案" eyebrow="私有信息，仅你和明确授权的人可见"><Card><EmptyState title="档案编辑即将开始" description="F0 先完成最小建档；完整习惯、性格和照护须知会在宠物世界阶段接入。" /></Card></PageShell>; }
