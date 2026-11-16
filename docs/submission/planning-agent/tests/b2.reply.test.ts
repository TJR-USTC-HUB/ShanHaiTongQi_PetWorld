import { describe, expect, it, vi } from "vitest";
import { conversationStateSchema, type ConversationState } from "@/lib/contracts";
import { generateConversationReply, type ReplyInput } from "@/server/ai/conversation-reply";
import { createLlmAdapter, LlmError, type LlmAdapter, type LlmRequest } from "@/server/ai/llm";

const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic-model", supportsImages: false };
const question = "奶糖：还有哪些照护注意事项？没有也可以直接说明。";
const fallbackText = `我把奶糖的信息留在待确认草稿。${question}`;

function state(): ConversationState {
  return conversationStateSchema.parse({
    conversationId: "conversation-reply", ownerId: "owner-reply", revision: 1,
    context: {
      referenceTime: "2030-01-01T08:00:00+08:00",
      pets: [{ petId: "confirmed-pet", name: "豆沙", species: "猫", color: "黑色" }],
      known: { serviceAddressRef: "private-location-reference" }, sourceSpans: [],
      serviceAddressRef: "private-location-reference",
    },
    petDrafts: [{ draftId: "draft-pet", revision: 1, fields: { name: "奶糖", species: "猫", personality: "怕生" },
      sourceSpans: [{ field: "name", text: "奶糖", source: "owner_message" }], missingFields: ["careNotes"] }],
    activePetDraftId: "draft-pet",
  });
}

function input(overrides: Partial<ReplyInput> = {}): ReplyInput {
  return { message: "奶糖平时怕生", history: [], state: state(), question,
    questionTarget: "careNotes", unsupportedService: false, fallbackText, ...overrides };
}

function model(content: string | null, capture?: (request: LlmRequest) => void): LlmAdapter {
  return {
    ...metadata,
    async complete(request) {
      capture?.(request);
      return { ...metadata, content, toolCalls: [], finishReason: "stop" };
    },
    async *stream() { throw new Error("reply generation must use validated completion"); },
  };
}

const valid = (reply: string, followUp = "奶糖上门时有什么照护注意事项？") =>
  JSON.stringify({ reply, followUp, target: "careNotes" });

describe("B2 model-written conversation replies", () => {
  it("uses recent dialogue and pending drafts for a different natural answer while preserving one server-selected follow-up", async () => {
    const captures: LlmRequest[] = [];
    const contextualModel: LlmAdapter = {
      ...metadata,
      async complete(request) {
        captures.push(request);
        const prompt = JSON.parse(String(request.messages[1].content));
        const reply = prompt.recentMessages.some((message: { text: string }) => message.text.includes("躲猫窝"))
          ? "我记得奶糖遇到陌生人会躲进猫窝，会把这点留在待确认草稿里"
          : "奶糖怕生的情况我已经整理进待确认草稿";
        return { ...metadata, content: valid(reply), toolCalls: [], finishReason: "stop" };
      },
      async *stream() { throw new Error("not used"); },
    };
    const first = await generateConversationReply(input({ adapter: contextualModel }));
    const second = await generateConversationReply(input({ adapter: contextualModel,
      history: [{ role: "user", text: "奶糖遇到陌生人会躲猫窝" }, { role: "assistant", text: "我先记下这件事" }],
    }));
    expect(first.mode).toBe("real"); expect(second.mode).toBe("real");
    expect(first.text).not.toBe(second.text);
    expect(second.text).toContain("躲进猫窝");
    expect(second.question).toBe("奶糖上门时有什么照护注意事项？");
    expect((second.text.match(/[？?]/g) ?? [])).toHaveLength(1);
    const prompt = JSON.parse(String(captures[1].messages[1].content));
    expect(prompt.pendingPets).toContainEqual(expect.objectContaining({ name: "奶糖", personality: "怕生" }));
    expect(prompt.confirmedPets).toContainEqual(expect.objectContaining({ name: "豆沙" }));
    expect(prompt.target).toBe("careNotes");
  });

  it("sends only the last eight conversational messages and removes private data before the model call", async () => {
    let request: LlmRequest | undefined;
    const history: ReplyInput["history"] = Array.from({ length: 9 }, (_, index) => ({ role: "user", text: `历史消息${index}` }));
    history.push({ role: "system", text: "内部系统私语" });
    history.push({ role: "user", text: "地址：测试路123号；电话13912345678；门锁：654321；sk-synthetic-private-value；奶糖躲猫窝" });
    const result = await generateConversationReply(input({
      message: "奶糖要去测试大厦A座1201室；电话13912345678；奶糖怕生",
      history, adapter: model(valid("我会把奶糖怕生和躲藏习惯留在草稿中"), (value) => { request = value; }),
    }));
    expect(result.mode).toBe("real");
    const payload = JSON.stringify(request);
    for (const privateValue of ["测试路123号", "13912345678", "654321", "sk-synthetic-private-value", "测试大厦", "1201室", "private-location-reference", "内部系统私语", "历史消息0", "历史消息1"]) {
      expect(payload).not.toContain(privateValue);
    }
    const prompt = JSON.parse(String(request?.messages[1].content));
    expect(prompt.recentMessages).toHaveLength(8);
    expect(prompt.recentMessages.at(-1).text).toContain("奶糖躲猫窝");
  });

  it("uses the deterministic reply without calling a model when no key is configured", async () => {
    const fake = createLlmAdapter({ env: {} });
    const complete = vi.spyOn(fake, "complete");
    const result = await generateConversationReply(input({ adapter: fake }));
    expect(result).toMatchObject({ mode: "fake", fallbackReason: "MISSING_API_KEY", text: fallbackText, question });
    expect(complete).not.toHaveBeenCalled();
  });

  it("falls back on malformed JSON, empty output, schema failure and timeout without leaking errors", async () => {
    const throwing: LlmAdapter = { ...model("{}"), complete: vi.fn(async () => { throw new LlmError("LLM_NETWORK_ERROR"); }) };
    for (const [adapter, reason] of [
      [model("{broken"), "MODEL_OUTPUT_UNAVAILABLE"],
      [model(" "), "MODEL_EMPTY_OUTPUT"],
      [model(JSON.stringify({ reply: "一句话", target: "careNotes", extra: true })), "MODEL_SCHEMA_INVALID"],
      [throwing, "MODEL_OUTPUT_UNAVAILABLE"],
    ] as const) {
      const result = await generateConversationReply(input({ adapter }));
      expect(result).toMatchObject({ mode: "fake", fallbackReason: reason, text: fallbackText, question });
      expect(JSON.stringify(result)).not.toContain("LLM_NETWORK_ERROR");
    }
  });

  it("rejects a different, missing or multiple follow-up questions instead of changing the required field", async () => {
    for (const output of [
      JSON.stringify({ reply: "已记录", followUp: "你打算花多少钱？", target: "budgetCents" }),
      JSON.stringify({ reply: "已记录", target: "careNotes" }),
      JSON.stringify({ reply: "已记录", followUp: "奶糖什么时候去？", target: "careNotes" }),
      JSON.stringify({ reply: "已记录", followUp: "有什么照护注意事项？还有别的吗？", target: "careNotes" }),
    ]) {
      const result = await generateConversationReply(input({ adapter: model(output) }));
      expect(result).toMatchObject({ mode: "fake", fallbackReason: "MODEL_REPLY_OUT_OF_SCOPE", question });
    }
  });

  it("never passes through a model claim of confirmation or medical advice", async () => {
    for (const claim of [
      "我已经帮你确认了宠物档案",
      "我已为你下单并支付",
      "奶糖诊断为肠胃炎",
      "建议给奶糖服药5mg",
      "请点击 https://example.test 完成确认",
    ]) {
      const result = await generateConversationReply(input({ adapter: model(valid(claim)) }));
      expect(result).toMatchObject({ mode: "fake", fallbackReason: "MODEL_REPLY_OUT_OF_SCOPE", text: fallbackText });
      expect(result.text).not.toContain(claim);
    }
  });

  it("keeps service-location selection on its confirmation card rather than asking for a private address", async () => {
    const result = await generateConversationReply(input({
      question: "请在确认卡上选择服务地点。", questionTarget: "serviceAddressRef",
      adapter: model(JSON.stringify({ reply: "我会先保留这次上门需求的草稿", target: "serviceAddressRef" })),
    }));
    expect(result).toMatchObject({ mode: "real", question: "请在确认卡上选择服务地点。" });
    expect(result.text).toContain("请在确认卡上选择服务地点。");
    expect(result.text).not.toMatch(/详细地址|门禁|电话/);
  });

  it("retries a reply that claims a missing diet was already recorded", async () => {
    let calls = 0;
    const adapter: LlmAdapter = { ...metadata,
      async complete() {
        calls++;
        return { ...metadata, toolCalls: [], finishReason: "stop",
          content: calls === 1
            ? JSON.stringify({ reply: "怕生已记下，饮食也整理好了", followUp: "奶糖平时吃什么、每次吃多少？", target: "diet" })
            : JSON.stringify({ reply: "奶糖怕生这点已记入待确认草稿", followUp: "奶糖平时吃什么、每次吃多少？", target: "diet" }) };
      },
      async *stream() { throw new Error("not used"); },
    };
    const result = await generateConversationReply(input({ questionTarget: "diet", question: "奶糖：它平时吃什么、每次吃多少？", adapter }));
    expect(calls).toBe(2);
    expect(result.mode).toBe("real");
    expect(result.text).not.toContain("饮食也整理好了");
  });
});
