import { PageShell } from "@/components/layout/PageShell";
import { BookingView } from "@/components/service/BookingView";
export default async function BookingPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <PageShell title="预约详情" eyebrow="状态变化会真实保存"><BookingView id={id} /></PageShell>; }
