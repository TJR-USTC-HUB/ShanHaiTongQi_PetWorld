import { createConversationService } from "@/server/agent/conversation";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";
import { createProductLlmAdapter } from "@/server/ai/usage-store";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";

type Runtime = ReturnType<typeof createConversationService>;

declare global {
  // eslint-disable-next-line no-var
  var __petworldConversationRuntime: Runtime | undefined;
}

/** The product boundary owns this wiring; B only receives ConversationDomainServices. */
export function getConversationRuntime(): Runtime {
  if (!globalThis.__petworldConversationRuntime) {
    globalThis.__petworldConversationRuntime = createConversationService({
      services: new PrismaConversationDomainServices(),
      store: new MemoryAgentExecutionStore(),
      adapter: createProductLlmAdapter(),
    });
  }
  return globalThis.__petworldConversationRuntime;
}

export function getConversationServices() {
  return new PrismaConversationDomainServices();
}
