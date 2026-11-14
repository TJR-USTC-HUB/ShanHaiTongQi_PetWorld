import { vi } from "vitest";
import { careContractInputSchema } from "@/lib/contracts";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";

export function careInput(overrides: Record<string, unknown> = {}) {
  return careContractInputSchema.parse({
    order: { orderId: "order-care-1", ownerId: "owner-care-1", petId: "pet-care-1", providerId: "provider-care-1", source: "MERCHANT_OWNED", status: "DRAFT" },
    nextVersion: 1,
    pet: { petId: "pet-care-1", name: "年糕", species: "猫", color: "橘色", personality: "亲人", diet: "常规猫粮" },
    request: { requestId: "request-care-1", known: { serviceType: "CAT_HOME_VISIT", petId: "pet-care-1", preferredStart: "2030-01-03T09:00:00+08:00", preferredEnd: "2030-01-03T10:00:00+08:00", budgetCents: 8000 }, missingRequired: [], ownerQuestions: [],
      sourceSpans: [
        { field: "serviceType", text: "猫咪上门照护", source: "owner_message" }, { field: "petId", text: "年糕", source: "pet_profile" },
        { field: "preferredStart", text: "2030年1月3日9点到10点", source: "owner_message" }, { field: "preferredEnd", text: "2030年1月3日9点到10点", source: "owner_message" },
        { field: "budgetCents", text: "预算80元", source: "owner_message" },
      ],
    },
    provider: { providerId: "provider-care-1", serviceTypes: ["CAT_HOME_VISIT"], taskCodes: ["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "CHECKOUT"], quoteCents: 8000, cancellationTerms: "提前取消由双方另行确认，费用仅为模拟。" },
    ...overrides,
  });
}
export function orderedModelResponse(request: LlmRequest): string {
  const catalog = JSON.parse(String(request.messages.at(-1)!.content)) as { instructions: Array<{ id: string }>; questions: Array<{ id: string }> };
  return JSON.stringify({ instructionIds: catalog.instructions.map((item) => item.id), questionIds: catalog.questions.map((item) => item.id) });
}
export function careModel(reply: (request: LlmRequest, attempt: number) => string | null | Promise<string | null>): LlmAdapter & { complete: ReturnType<typeof vi.fn<LlmAdapter["complete"]>> } {
  const meta = { mode: "real" as const, provider: "deepseek" as const, model: "mock-care-model", supportsImages: false };
  let attempt = 0;
  return { ...meta, complete: vi.fn(async (request: LlmRequest) => ({ ...meta, content: await reply(request, ++attempt), toolCalls: [], finishReason: "stop" })), async *stream() { throw new Error("UNUSED_STREAM"); } };
}
