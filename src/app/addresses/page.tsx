import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { AddressBook } from "@/components/address/AddressBook";
import { requirePageUser } from "@/server/auth/page-user";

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
    <div className="min-h-[100dvh] bg-[#FAF4EC] text-[#3B2B21]">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[460px] flex-col bg-[#FFFBF5] shadow-[0_0_40px_rgba(74,47,29,0.08)]">
        <header className="sticky top-0 z-30 flex h-[54px] items-center justify-between border-b border-[#EFE3D5] bg-[#FFFBF5]/95 px-4 backdrop-blur">
          <Link
            href={backHref}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-sm font-semibold text-[#6E594C] hover:bg-[#F5EBE0]"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>返回</span>
          </Link>
          <h1 className="text-[16px] font-extrabold tracking-wide text-[#3B2B21]">常用上门地址</h1>
          <span className="shrink-0 whitespace-nowrap text-right text-xs text-[#9A8578]">暖纸地址簿</span>
        </header>
        <main className="flex-1 px-4 pb-8 pt-3">
          <AddressBook conversationId={conversationId} backHref={backHref} />
        </main>
      </div>
    </div>
  );
}
