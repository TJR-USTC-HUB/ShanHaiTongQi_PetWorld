import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export default async function PetsPage() {
  const user = await getCurrentUser();
  const pets = user ? await prisma.pet.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, species: true, birthApprox: true, slug: true } }) : [];
  return <PageShell title="毛孩子" eyebrow="一份档案，陪它走过每个日常"><div className="stack">{pets.length ? pets.map((pet) => <Link href={`/pet/${pet.id}`} key={pet.id}><Card><h2>{pet.name}</h2><p className="muted">{pet.species}{pet.birthApprox ? ` · ${pet.birthApprox}` : ""}</p><span className="text-link">查看档案</span></Card></Link>) : <Card><EmptyState title="还没有宠物档案" description="可以在对话中描述它，或从建档页开始。" action={<Link className="text-link" href="/onboarding">建立档案</Link>} /></Card>}<Link className="ui-button ui-button-primary" href="/assistant">在对话里添加宠物</Link></div></PageShell>;
}
