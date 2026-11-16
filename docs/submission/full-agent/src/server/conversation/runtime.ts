import { PrismaConversationDomainServices } from "./prisma";
import { createConversationService } from "@/server/agent/conversation";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";

const services = new PrismaConversationDomainServices();
const store = new MemoryAgentExecutionStore();
export { services as conversationServices };
export const conversationService = createConversationService({ services, store });

