import { Card, EmptyState } from "@/components/ui";
import { getPublicPet } from "@/server/pets/world";

export const dynamic = "force-dynamic";

export default async function PublicPetPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const pet = await getPublicPet(slug);
  return <main className="app-frame"><div className="page-content"><p className="eyebrow">山海同栖 · 公开宠物主页</p>{pet ? <><h1>{pet.name} 的生活空间</h1><Card><div className="hero-card"><div className="hero-avatar">{pet.name.slice(0, 1)}</div><div><h2>{pet.name}</h2><p>{pet.species}{pet.birthApprox ? ` · ${pet.birthApprox}` : ""}</p></div></div><div className="stack" style={{ marginTop: 16 }}>{pet.publicBio && <section><h2>关于它</h2><p className="muted">{pet.publicBio}</p></section>}{pet.publicPersonality && <section><h2>性格</h2><p className="muted">{pet.publicPersonality}</p></section>}{pet.publicDiet && <section><h2>饮食</h2><p className="muted">{pet.publicDiet}</p></section>}{pet.publicCareNotes && <section><h2>照护须知</h2><p className="muted">{pet.publicCareNotes}</p></section>}</div></Card></> : <Card><EmptyState title="这只宠物暂未公开" description="主人关闭了公开链接，或链接已经失效。" /></Card>}</div></main>;
}
