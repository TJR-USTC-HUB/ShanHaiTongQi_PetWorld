import { PageShell } from "@/components/layout/PageShell";
import { AddressBook } from "@/components/address/AddressBook";
import { requirePageUser } from "@/server/auth/page-user";

export default async function AddressesPage({ searchParams }: { searchParams: Promise<{ conversationId?: string | string[] }> }) {
  const query = await searchParams;
  const conversationId = typeof query.conversationId === "string" ? query.conversationId : undefined;
  await requirePageUser(`/addresses${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ""}`);
  return <PageShell title="服务地址" eyebrow="保存一次，下次复用"><AddressBook conversationId={conversationId} /></PageShell>;
}
