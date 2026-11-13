import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function NewRequestPage() { return <PageShell title="提出照护需求" eyebrow="先说清楚宠物需要什么"><Card><EmptyState title="需求表单即将接入" description="F4 会接入日期、方式、区域、预算和补充要求。" /></Card></PageShell>; }
