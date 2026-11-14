import { PageShell } from "@/components/layout/PageShell";
import Link from "next/link";
import { Card, EmptyState } from "@/components/ui";
import { getProviderDetails } from "@/server/providers";

export const dynamic = "force-dynamic";

export default async function ProviderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const provider = await getProviderDetails(id);
  return <PageShell title="服务方详情" eyebrow="公开资料与服务范围">{provider ? <div className="stack"><Card><div className="section-heading"><h2>{provider.businessName ?? "个人照护者"}</h2><span className="tag tag-soft">{provider.type === "business" ? "专业商家" : "个人照护者"}</span></div><p className="muted">资料人工审核{provider.isExample ? " · 示例资料" : ""}</p><p>{provider.bio}</p><p className="muted">服务类型：{provider.serviceTypes.join("、")}</p><p className="muted">适用宠物：{provider.species.join("、")}</p><p className="muted">服务区域：{provider.districts.join("、")}</p><p>{provider.priceText}</p>{provider.type === "business" && !provider.hasBookingAccount ? <p className="muted">该商家暂未开通在线接单（示例资料）</p> : <Link className="ui-button ui-button-primary" href={`/service/request/new?providerId=${encodeURIComponent(provider.id)}`}>进入预约</Link>}</Card><Card><h2>公开宠物主页</h2>{provider.publicPets.length ? <div className="quick-actions">{provider.publicPets.map((pet) => <Link className="action-card" href={`/p/${pet.slug}`} key={pet.id}><strong>{pet.name}</strong><span>{pet.species} · 查看公开资料</span></Link>)}</div> : <EmptyState title="暂无关联的公开宠物" description="服务方暂未关联可公开展示的宠物主页。" />}</Card><Card><h2>真实评价</h2><p className="muted">暂无真实评价</p></Card></div> : <Card><EmptyState title="服务方不存在或暂未上架" description="可以回到服务目录重新选择。" /></Card>}</PageShell>;
}
