import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function CarePage() { return <PageShell title="养护" eyebrow="让每天的小事有迹可循"><Card><EmptyState title="今天还没有记录" description="F2 会在这里接入快速记录、提醒和时间线回写。" action={<Link className="text-link" href="/assistant">先问问 AI</Link>} /></Card></PageShell>; }
