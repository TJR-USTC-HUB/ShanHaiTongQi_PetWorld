import { ReviewDetail } from "@/components/admin/Reviews";
export default async function AdminReviewDetailPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <ReviewDetail id={id} />; }
