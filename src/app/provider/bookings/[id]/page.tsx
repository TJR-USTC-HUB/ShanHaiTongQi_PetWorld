import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function ProviderBookingPage() { return <PageShell title="照护订单" eyebrow="只看本次授权的内容"><Card><EmptyState title="还没有接到订单" description="审核通过后，照护者可以在这里接单和提交履约记录。" /></Card></PageShell>; }
