import { PageShell } from "@/components/layout/PageShell";
import { ProviderApplicationForm } from "@/components/providers/ProviderApplicationForm";
import Link from "next/link";
export default function BecomeProviderPage() { return <PageShell title="宠托师资料" eyebrow="资料人工审核"><Link className="text-link provider-back-link" href="/assistant">← 返回主人端</Link><ProviderApplicationForm /></PageShell>; }
