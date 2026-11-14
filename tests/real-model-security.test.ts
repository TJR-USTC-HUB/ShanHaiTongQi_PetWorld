import { describe, expect, it } from "vitest";
import type { ConversationContext } from "@/lib/contracts";
import { extractConversation, extractWithRules } from "@/server/ai/conversation-extractor";
import { generateCareContract } from "@/server/ai/care-contract";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";
import { careInput } from "./fixtures/b3";

const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic-security-model", supportsImages: false };

function adapter(reply: (request: LlmRequest) => string, capture: LlmRequest[]) : LlmAdapter {
  return {
    ...metadata,
    async complete(request) {
      capture.push(structuredClone(request));
      return { ...metadata, content: reply(request), toolCalls: [], finishReason: "stop" };
    },
    async *stream() { throw new Error("not used"); },
  };
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

describe("real-model request privacy boundary", () => {
  it("sends district-only context and never sends address, phone, door code, or key material", async () => {
    const message = "请明天上午上门照护猫，地点是海淀区，详细地址测试大厦A座1201室，电话13912345678，门锁密码987654，密钥sk-synthetic-secret。";
    const context: ConversationContext = {
      referenceTime: "2026-11-14T10:00:00+08:00",
      pets: [],
      known: {},
      sourceSpans: [],
    };
    const requests: LlmRequest[] = [];
    const base = extractWithRules({ message, context });
    const result = await extractConversation({
      message,
      context,
      adapter: adapter(() => json({ pets: base.pets, request: base.request, unsupportedService: base.unsupportedService }), requests),
    });
    expect(result.mode).toBe("real");
    const payload = json(requests);
    for (const privateValue of ["测试大厦", "A座", "1201室", "13912345678", "987654", "sk-synthetic-secret"]) {
      expect(payload).not.toContain(privateValue);
    }
    expect(payload).toContain("海淀区");
    expect(result.request.known.district).toBe("海淀区");
  });

  it("keeps private location references out of contract prompts while preserving a public district", async () => {
    const input = careInput();
    input.pet.careNotes = "服务区域海淀区；地址测试大厦A座1201室；电话13912345678；门锁密码987654；sk-synthetic-secret";
    input.request.known.serviceAddressRef = "opaque-address-ref";
    input.request.sourceSpans.push({ field: "serviceAddressRef", text: "opaque-address-ref", source: "owner_message" });
    const requests: LlmRequest[] = [];
    const result = await generateCareContract(input, adapter((request) => {
      const user = request.messages.find((message) => message.role === "user");
      const data = JSON.parse(String(user?.content ?? "{}")) as { instructions?: Array<{ id: string }>; questions?: Array<{ id: string }> };
      return json({ instructionIds: (data.instructions ?? []).map((item) => item.id), questionIds: (data.questions ?? []).map((item) => item.id) });
    }, requests));
    expect(result.mode).toBe("real");
    const payload = json(requests);
    for (const privateValue of ["测试大厦", "A座", "1201室", "13912345678", "987654", "sk-synthetic-secret", "opaque-address-ref"]) {
      expect(payload).not.toContain(privateValue);
    }
    expect(payload).toContain("海淀区");
  });
});
