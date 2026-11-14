import Link from "next/link";
import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export default async function PetsPage() {
  const user = await getCurrentUser();
  const pets = user ? await prisma.pet.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, species: true, birthApprox: true, slug: true } }) : [];
  return <PageShell title="毛孩子" eyebrow="一份档案，陪它走过每个日常"><div className="stack">{pets.length ? pets.map((pet) => <Card key={pet.id}><h2>{pet.name}</h2><p className="muted">{pet.species}{pet.birthApprox ? ` · ${pet.birthApprox}` : ""}</p><p className="muted">档案详情在对话中继续补充</p></Card>) : <Card><EmptyState title="还没有宠物档案" description="可以在对话中描述它，或从对话开始建档。" action={<Link className="text-link" href="/assistant">开始对话</Link>} /></Card>}<Link className="ui-button ui-button-primary" href="/assistant">在对话里添加宠物</Link></div></PageShell>;
}
