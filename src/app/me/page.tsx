import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { MyAccountPanel } from "@/components/account/MyAccountPanel";
import { Card } from "@/components/ui";

export default function Page() {
  return <PageShell title="我的" eyebrow="账号与服务入口"><div className="stack">
    <MyAccountPanel />
    <Card><h2>我的记录</h2><div className="form-stack" style={{ marginTop: 12 }}>
      <Link className="text-link" href="/addresses">管理服务地址</Link>
      <Link className="text-link" href="/pets">查看宠物档案</Link>
      <Link className="text-link" href="/calendar">查看已完成照护记录</Link>
    </div></Card>
  </div></PageShell>;
}
