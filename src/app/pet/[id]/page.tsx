import { PageShell } from "@/components/layout/PageShell";
import { PetHome } from "@/components/pets/PetHome";
export default async function PetPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <PageShell><PetHome id={id} /></PageShell>; }
