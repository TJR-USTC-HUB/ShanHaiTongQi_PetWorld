import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { AddressBook } from "@/components/address/AddressBook";
import { requirePageUser } from "@/server/auth/page-user";
import "@/styles/owner-entry.css";

export default async function AddressesPage({
  searchParams,
}: {
  searchParams: Promise<{ conversationId?: string | string[]; next?: string | string[] }>;
}) {
  const query = await searchParams;
  const conversationId = typeof query.conversationId === "string" ? query.conversationId : undefined;
  // 从对话里点进来时，选完地址必须回到这次对话（带上 conversationId），
  // 否则会掉回「我的」，用户以为地址丢了、还得重新发起需求。
  const defaultNext = conversationId ? `/mobile/publish?conversationId=${encodeURIComponent(conversationId)}` : "/mobile/me";
  const rawNext = typeof query.next === "string" ? query.next : defaultNext;
  const backHref = rawNext.startsWith("/") ? rawNext : defaultNext;

  await requirePageUser(`/addresses${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ""}`);

  return (
    <div className="owner-journal-address min-h-[100dvh] text-[#3B2B21]">
      <div className="owner-address-layout mx-auto flex min-h-[100dvh] w-full flex-col">
        <header className="owner-address-hero">
          <div className="owner-address-hero-art" aria-hidden="true">
            <svg viewBox="10 990 280 160" preserveAspectRatio="xMidYMid meet">
              <image href="/mobile-v2/me-art/art.png" width="941" height="1672" />
            </svg>
          </div>
          <Link href={backHref} className="owner-address-back">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>常用上门地址</span>
          </Link>
        </header>
        <main className="flex-1 px-4 pb-8 pt-1">
          <AddressBook conversationId={conversationId} backHref={backHref} />
        </main>
      </div>
    </div>
  );
}
