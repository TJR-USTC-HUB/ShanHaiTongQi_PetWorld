import { PageShell } from "@/components/layout/PageShell";
import { AdminProviders } from "@/components/providers/AdminProviders";
import { AdminChain } from "@/components/providers/AdminChain";
export default function Page() { return <PageShell title="管理后台" eyebrow="山海同栖"><AdminProviders /><AdminChain /></PageShell>; }
