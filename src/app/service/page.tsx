import { PageShell } from "@/components/layout/PageShell";
import { ServiceDirectory } from "@/components/providers/ServiceDirectory";
import { Suspense } from "react";
import { LoadingState } from "@/components/ui";
export default function ServicePage() { return <PageShell title="服务" eyebrow="把照护安排交给值得信任的人"><Suspense fallback={<LoadingState title="正在打开服务目录" />}><ServiceDirectory /></Suspense></PageShell>; }
