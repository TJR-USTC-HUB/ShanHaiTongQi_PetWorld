import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function ServicePage() { return <PageShell title="服务" eyebrow="把照护安排交给值得信任的人"><Card><EmptyState title="还没有托付记录" description="完成 F3/F4 后，这里会出现照护者目录和预约进度。" action={<Link className="text-link" href="/service/become-provider">成为照护者</Link>} /></Card></PageShell>; }
