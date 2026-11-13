import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function CareTokenPage() { return <PageShell title="照护卡" eyebrow="登录后按授权内容履约"><Card><EmptyState title="照护卡尚未开启" description="F0 不提供免登录照护链接，正式履约会使用登录态。" /></Card></PageShell>; }
