import { PageShell } from "@/components/layout/PageShell";
import { ConversationPanel } from "@/components/agent/ConversationPanel";
import { requirePageUser } from "@/server/auth/page-user";
import { createLlmAdapter } from "@/server/ai/llm";

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ conversationId?: string | string[] }> }) {
  const query = await searchParams;
  const conversationId = typeof query.conversationId === "string" ? query.conversationId : undefined;
  await requirePageUser(`/assistant${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ""}`);
  let modelStatus = "当前：fake/规则";
  try {
    const adapter = createLlmAdapter();
    if (adapter.mode === "real") {
      const names = { deepseek: "DeepSeek", openai: "OpenAI", qwen: "通义千问", opendev: "OpenDev", aikeyhub: "AIKeyHub" } as const;
      modelStatus = `当前：${names[adapter.provider]} 真实模型（已配置）`;
    }
  } catch { /* 配置不可用时，对话提取会安全回退到规则。 */ }
  return <PageShell><ConversationPanel modelStatus={modelStatus} /></PageShell>;
}
