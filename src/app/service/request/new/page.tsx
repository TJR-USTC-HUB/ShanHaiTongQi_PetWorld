import { PageShell } from "@/components/layout/PageShell";
import { NewRequestForm } from "@/components/service/NewRequestForm";
import { LoadingState } from "@/components/ui";
import { Suspense } from "react";
export default function NewRequestPage() { return <PageShell title="提出照护需求" eyebrow="先说清楚宠物需要什么"><Suspense fallback={<LoadingState title="正在准备需求表单" />}><NewRequestForm /></Suspense></PageShell>; }
