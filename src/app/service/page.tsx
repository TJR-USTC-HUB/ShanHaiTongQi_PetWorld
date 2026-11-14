import { redirect } from "next/navigation";
import { PageShell } from "@/components/layout/PageShell";
import { ServiceDirectory } from "@/components/providers/ServiceDirectory";

export default async function ServicePage({ searchParams }: { searchParams: Promise<{ orderId?: string }> }) {
  const { orderId } = await searchParams;
  if (!orderId) redirect("/assistant");
  return <PageShell title="选择宠托师" eyebrow="从符合范围的服务者中选择"><ServiceDirectory orderId={orderId} /></PageShell>;
}
