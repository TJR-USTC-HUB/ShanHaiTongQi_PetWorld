import { PageShell } from "@/components/layout/PageShell";
import { Card, EmptyState } from "@/components/ui";
export default function AssistantPage() { return <PageShell title="问问 AI" eyebrow="没有依据时，会直接告诉你不知道"><Card><EmptyState title="AI 助手还在准备中" description="没有模型密钥时也会使用 fake 模式，并把写入动作留给你确认。" /></Card></PageShell>; }
