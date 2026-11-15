import { PageShell } from "@/components/layout/PageShell";
import { AdminProviders } from "@/components/providers/AdminProviders";
import { AdminChain } from "@/components/providers/AdminChain";
import { AdminMetrics } from "@/components/providers/AdminMetrics";
export default function Page() { return <PageShell title="管理后台" eyebrow="山海同栖"><AdminMetrics /><AdminProviders /><AdminChain /></PageShell>; }
