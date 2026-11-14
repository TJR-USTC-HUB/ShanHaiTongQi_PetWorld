import { PageShell } from "@/components/layout/PageShell";
import { ProviderBookingWorkspace } from "@/components/service/ProviderBookingWorkspace";
export default async function ProviderBookingPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <PageShell title="照护订单" eyebrow="只看本次授权的内容"><ProviderBookingWorkspace id={id} /></PageShell>; }
