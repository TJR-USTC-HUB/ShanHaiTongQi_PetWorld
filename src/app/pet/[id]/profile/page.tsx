import { PageShell } from "@/components/layout/PageShell";
import { ProfileEditor } from "@/components/pets/ProfileEditor";

export default async function ProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PageShell title="宠物档案" eyebrow="私有信息，仅你和明确授权的人可见"><ProfileEditor id={id} /></PageShell>;
}
