import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { conversationStateSchema } from "@/lib/contracts";
import { generateConversationReply } from "@/server/ai/conversation-reply";
import { createProductLlmAdapter } from "@/server/ai/usage-store";
import { createConversationService } from "@/server/agent/conversation";
import { MemoryConversationDomainServices } from "@/server/agent/conversation-memory";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";

const adapter = createProductLlmAdapter();
const base = { conversationId: "synthetic-conversation", ownerId: "synthetic-owner", revision: 0,
  context: { referenceTime: "2030-01-01T08:00:00+08:00", pets: [], known: {}, sourceSpans: [] }, petDrafts: [] };
const cases = [
  { label: "greeting", input: {
    message: "你好", history: [], state: conversationStateSchema.parse(base),
    question: "请先告诉我其中一只猫的名字。", questionTarget: "name", unsupportedService: false,
    fallbackText: "你好，我可以先帮你整理猫咪档案。请先告诉我其中一只猫的名字。", adapter,
  } },
  { label: "follow-up", input: {
    message: "奶糖有点怕生，饮食我还没说。",
    history: [{ role: "user" as const, text: "我有一只白色的猫，叫奶糖。" }, { role: "assistant" as const, text: "我先把奶糖整理成草稿。它平时是什么性格？" }],
    state: conversationStateSchema.parse({ ...base, revision: 1, petDrafts: [{ draftId: "synthetic-draft", revision: 1,
      fields: { name: "奶糖", species: "猫", color: "白色", personality: "怕生" }, sourceSpans: [], missingFields: ["diet", "taboos"] }] }),
    question: "奶糖：它平时吃什么、每次吃多少？", questionTarget: "diet", unsupportedService: false,
    fallbackText: "奶糖的档案还在待确认草稿中。它平时吃什么、每次吃多少？", adapter,
  } },
];

async function main() {
  const results = [];
  for (const item of cases) {
    const reply = await generateConversationReply(item.input);
    results.push({ case: item.label, mode: reply.mode, fallbackReason: reply.fallbackReason ?? null, text: reply.text });
  }
  const services = new MemoryConversationDomainServices([conversationStateSchema.parse(base)]);
  const dialogue = createConversationService({ services, store: new MemoryAgentExecutionStore(), adapter });
  const greeting = await dialogue.respond({ conversationId: base.conversationId, messageId: "greeting", message: "你好" }, base.ownerId);
  services.setConversationHistory(base.conversationId, base.ownerId, [
    { role: "user", text: "你好" }, { role: "assistant", text: greeting.text },
  ]);
  const profile = await dialogue.respond({ conversationId: base.conversationId, messageId: "profile", message: "我有一只白色的猫叫奶糖，它有点怕生。" }, base.ownerId);
  const flow = [greeting, profile].map((response) => ({ replyMode: response.replyMode, extractMode: response.mode,
    replyFallbackReason: response.replyFallbackReason ?? null, extractionFallbackReason: response.fallbackReason ?? null,
    cardCount: response.cards.length, text: response.text }));
  const artifact = `experiments/b2-reply-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  await mkdir("experiments", { recursive: true });
  await writeFile(artifact, JSON.stringify({ provider: adapter.provider, model: adapter.model, results, flow }, null, 2), "utf8");
  console.log(JSON.stringify({ provider: adapter.provider, model: adapter.model, results, flow, artifact }));
  if (adapter.mode === "real" && (results.some((item) => item.mode !== "real") || flow.some((item) => item.replyMode !== "real"))) process.exitCode = 1;
}

void main();
