import { describe, expect, it, vi } from "vitest";
import { conversationStateSchema, type ConversationState, type ConversationStreamEvent } from "@/lib/contracts";
import { createConversationService, createParseRequestTool } from "@/server/agent/conversation";
import { MemoryConversationDomainServices } from "@/server/agent/conversation-memory";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";
import { createLlmAdapter, type LlmAdapter, type LlmRequest } from "@/server/ai/llm";

const twoCats = "我有两只猫：小雪是白色猫，2岁，怕生，每天吃猫粮，不能吃鱼；小墨是黑色猫，3岁，温顺，每天吃鸡肉，不能吃牛奶。";
function fixture(overrides: Partial<ConversationState> = {}) {
  const state = conversationStateSchema.parse({ conversationId: "conversation-1", ownerId: "owner-1", revision: 0,
    context: { referenceTime: "2030-01-01T08:00:00+08:00", pets: [], known: {}, sourceSpans: [] }, petDrafts: [], ...overrides,
  });
  const services = new MemoryConversationDomainServices([state]);
  const store = new MemoryAgentExecutionStore();
  const service = createConversationService({ services, store, adapter: createLlmAdapter({ env: { AI_MODE: "fake" } }) });
  return { state, services, store, service };
}
const turn = (message: string, messageId = "message-1") => ({ conversationId: "conversation-1", messageId, message });
describe("B2 conversation and explicit draft confirmation through domain ports", () => {
  it("uses a model reply with recent context while keeping pet creation behind the card click", async () => {
    const f = fixture();
    f.services.setConversationHistory("conversation-1", "owner-1", [{ role: "user", text: "我想先给小雨建档。" }]);
    const requests: LlmRequest[] = [];
    const adapter: LlmAdapter = { mode: "real", provider: "deepseek", model: "synthetic", supportsImages: false,
      async complete(request) {
        requests.push(request);
        if (String(request.messages[0]?.content).includes("只做猫咪建档")) throw new Error("synthetic extraction failure");
        return { mode: "real", provider: "deepseek", model: "synthetic", supportsImages: false,
          content: JSON.stringify({ reply: "我记得你想先给小雨建档。", followUp: "小雨有什么饮食禁忌？", target: "taboos" }), toolCalls: [], finishReason: "stop" };
      },
      async *stream() { throw new Error("not used"); },
    };
    const service = createConversationService({ services: f.services, store: new MemoryAgentExecutionStore(), adapter });
    const response = await service.respond(turn("我有一只猫叫小雨。"), "owner-1");
    expect(response).toMatchObject({ mode: "fake", replyMode: "real", question: "小雨有什么饮食禁忌？" });
    expect(response.text).toContain("我记得你想先给小雨建档");
    expect(JSON.stringify(requests.at(-1))).toContain("我想先给小雨建档");
    expect(response.cards).toHaveLength(1);
    expect(f.services.createdPets.size).toBe(0);
    const card = response.cards[0];
    if (card.kind !== "PET_PROFILE_CONFIRM") throw new Error("Expected pet confirmation card");
    await service.confirmPet({ conversationId: "conversation-1", draftId: card.data.draftId, draftRevision: card.data.revision }, "owner-1");
    expect(f.services.createdPets.size).toBe(1);
  });
  it("answers a greeting with a concrete next step instead of repeating a generic confirmation", async () => {
    const f = fixture();
    const response = await f.service.respond(turn("你好"), "owner-1");
    expect(response.text).toContain("是什么动物");
    expect(response.cards).toEqual([]);
    expect(response.mode).toBe("fake");
  });
  it("returns two separate pet cards without writing pets, then confirms only one", async () => {
    const f = fixture(); const response = await f.service.respond(turn(twoCats), "owner-1");
    const pets = response.cards.filter((card) => card.kind === "PET_PROFILE_CONFIRM");
    expect(pets).toHaveLength(2); expect(pets.map((card) => card.data.fields.name)).toEqual(["小雪", "小墨"]);
    // 两只猫已写明性格和禁忌：不再追问注意事项，只提示核对卡片
    expect(response.question).toBeUndefined(); expect(response.text).toContain("请核对卡片");
    expect(f.services.createdPets.size).toBe(0);
    const input = { conversationId: "conversation-1", draftId: pets[0].data.draftId, draftRevision: pets[0].data.revision };
    await f.service.confirmPet(input, "owner-1");
    expect(f.services.createdPets.size).toBe(1);
    expect([...f.services.createdPets.values()][0].fields.name).toBe("小雪");
    expect((await f.services.readConversation("conversation-1", "owner-1")).petDrafts[1].confirmedPetId).toBeUndefined();
  });
  it("deduplicates message replays and concurrent confirmation", async () => {
    const f = fixture(); const [a, b] = await Promise.all([f.service.respond(turn(twoCats), "owner-1"), f.service.respond(turn(twoCats), "owner-1")]);
    expect(a).toEqual(b);
    const pet = a.cards.find((card) => card.kind === "PET_PROFILE_CONFIRM")!;
    if (pet.kind !== "PET_PROFILE_CONFIRM") throw new Error("Expected a pet draft card");
    const input = { conversationId: "conversation-1", draftId: pet.data.draftId, draftRevision: pet.data.revision };
    const [first, second] = await Promise.all([f.service.confirmPet(input, "owner-1"), f.service.confirmPet(input, "owner-1")]);
    expect(first).toEqual(second); expect(f.services.createdPets.size).toBe(1);
  });
  it("assigns later names to distinct anonymous drafts rather than overwriting the active cat", async () => {
    const f = fixture();
    await f.service.respond(turn("我有两只猫"), "owner-1");
    const response = await f.service.respond(turn(twoCats, "names"), "owner-1");
    const pets = response.cards.filter((card) => card.kind === "PET_PROFILE_CONFIRM");
    expect(pets.map((card) => card.data.fields.name)).toEqual(["小雪", "小墨"]);
    expect(new Set(pets.map((card) => card.id)).size).toBe(2);
    expect((await f.services.readConversation("conversation-1", "owner-1")).petDrafts).toHaveLength(2);
  });
  it("serializes different messages and keeps bound request and conversation drafts consistent", async () => {
    const f = fixture({ requestId: "request-1", orderId: "order-1" });
    const responses = await Promise.all([f.service.respond(turn("需要上门喂猫，预算70元", "price-70"), "owner-1"), f.service.respond(turn("需要上门喂猫，预算99元", "price-99"), "owner-1")]);
    expect(responses.map((response) => response.revision)).toEqual([1, 2]);
    const state = await f.services.readConversation("conversation-1", "owner-1");
    expect(state.requestDraft?.known.budgetCents).toBe(9900);
    expect(f.services.parsedRequests.get("request-1")?.known).toEqual(state.requestDraft?.known);
  });
  it("commits neither partial request data nor a stale conversation across service instances", async () => {
    const f = fixture({ requestId: "request-1", orderId: "order-1" });
    const other = createConversationService({ services: f.services, store: new MemoryAgentExecutionStore(), adapter: createLlmAdapter({ env: { AI_MODE: "fake" } }) });
    const outcomes = await Promise.allSettled([f.service.respond(turn("需要上门喂猫，预算70元", "price-70"), "owner-1"), other.respond(turn("需要上门喂猫，预算99元", "price-99"), "owner-1")]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const state = await f.services.readConversation("conversation-1", "owner-1");
    expect(f.services.parsedRequests.get("request-1")?.known).toEqual(state.requestDraft?.known);
    expect(state.revision).toBe(1);
  });
  it("rejects forged actors, foreign sessions and draft payload tampering", async () => {
    const f = fixture();
    await expect(f.service.respond(turn(twoCats), "other-owner")).rejects.toThrow("CONVERSATION_ACCESS_DENIED");
    await expect(f.service.respond({ ...turn(twoCats), actorId: "owner-1" }, "owner-1")).rejects.toThrow();
    await expect(f.service.confirmPet({ conversationId: "conversation-1", draftId: "foreign", draftRevision: 1, fields: { name: "forged" } }, "owner-1")).rejects.toThrow();
    expect(f.services.createdPets.size).toBe(0);
  });
  it("asks one missing pet field and applies a short answer to the server-selected draft", async () => {
    const f = fixture(); const first = await f.service.respond(turn("我有一只猫叫小雨。"), "owner-1");
    // 只追问缺的：饮食禁忌 → 注意事项；毛色、年龄、性格都不追问
    expect(first.question).toContain("禁忌"); expect((first.question?.match(/[？?]/g) ?? [])).toHaveLength(1);
    const second = await f.service.respond(turn("不能吃牛肉", "message-2"), "owner-1");
    const state = await f.services.readConversation("conversation-1", "owner-1");
    expect(state.petDrafts).toHaveLength(1); expect(state.petDrafts[0].fields).toMatchObject({ name: "小雨", species: "猫", taboos: "不能吃牛肉" });
    expect(second.question).toContain("注意事项"); expect(second.question).not.toContain("禁忌"); expect(state.petDrafts[0].revision).toBe(2);
    await expect(f.service.confirmPet({ conversationId: "conversation-1", draftId: state.petDrafts[0].draftId, draftRevision: 1 }, "owner-1")).rejects.toThrow("PET_DRAFT_CONFIRMATION_FAILED");
  });
  it("keeps an unbound request as a conversation draft and asks only one question", async () => {
    const f = fixture(); const response = await f.service.respond(turn("需要猫咪上门照护，预算90元。"), "owner-1");
    const request = response.cards.find((card) => card.kind === "REQUEST_CONFIRM")!;
    if (request.kind !== "REQUEST_CONFIRM") throw new Error("Expected a request draft card");
    expect(request.data.known.budgetCents).toBe(9000);
    expect(request.data.requestId).toBeUndefined(); expect(request.data.ownerQuestions).toHaveLength(1);
    expect(request.data.missingRequired).toContain("preferredStart");
    expect(request.data.missingRequired).toContain("serviceAddressRef");
    expect(f.services.parsedRequests.size).toBe(0); expect(f.services.createdPets.size).toBe(0);
  });
  it("returns a request card for the natural pet wording used in the owner flow", async () => {
    const f = fixture({ context: { referenceTime: "2030-01-01T08:00:00+08:00", pets: [{ petId: "pet-1", name: "奶糖", species: "猫" }], known: {}, sourceSpans: [] } });
    const response = await f.service.respond(turn("我需要明天中午喂我的宠物"), "owner-1");
    const request = response.cards.find((card) => card.kind === "REQUEST_CONFIRM");
    expect(request?.data).toMatchObject({ known: { serviceType: "PET_HOME_VISIT", petId: "pet-1" } });
    expect(request?.data.missingRequired).toContain("preferredStart");
    expect(response.text).toBe(response.question);   // 只追问缺的一项，不重复套话
  });
  it("returns an explicit decision and asks for the next missing service fact", async () => {
    const f = fixture({ context: { referenceTime: "2030-01-01T08:00:00+08:00", pets: [{ petId: "pet-1", name: "奶糖", species: "猫" }], known: {}, sourceSpans: [] } });
    const response = await f.service.respond(turn("我希望喂猫，明天，20G"), "owner-1");
    const request = response.cards.find((card) => card.kind === "REQUEST_CONFIRM");
    expect(request?.kind).toBe("REQUEST_CONFIRM");
    if (request?.kind !== "REQUEST_CONFIRM") throw new Error("Expected request draft");
    expect(request.data.missingRequired).toContain("serviceAddressRef");
    expect(request.data.missingRequired).toContain("preferredStart");
    expect(request.data.missingRequired).toContain("foodLocationRef");
    expect(request.data.ownerQuestions[0]).toContain("服务地点");
    expect(response.text).toContain("服务地点");
    expect(response.text).not.toMatch(/待确认草稿|价格和协议/);
  });
  it("keeps one anonymous cat draft; asks only taboos and notes; unanswered ones default to 没有", async () => {
    const f = fixture();
    let response = await f.service.respond(turn("我有一只猫"), "owner-1");
    expect(response.question).toContain("禁忌");
    const originalId = response.cards[0].id;
    response = await f.service.respond(turn("不能吃鸡肉", "short-0"), "owner-1");
    expect(response.cards.filter((card) => card.kind === "PET_PROFILE_CONFIRM")).toHaveLength(1);
    expect(response.cards[0].id).toBe(originalId);
    expect(response.question).toContain("注意事项");
    // 注意事项问过了，这一轮没提到：默认没有，不再追问
    response = await f.service.respond(turn("白色，2岁", "short-1"), "owner-1");
    const state = await f.services.readConversation("conversation-1", "owner-1");
    expect(state.petDrafts).toHaveLength(1);
    expect(state.petDrafts[0].fields).toMatchObject({ species: "猫", taboos: "不能吃鸡肉", careNotes: "没有" });
    expect(response.question).toBeUndefined();
    expect(f.services.createdPets.size).toBe(0);
  });
  it("饮食禁忌问过之后用户转去说别的：禁忌默认没有", async () => {
    const f = fixture();
    await f.service.respond(turn("我有一只猫"), "owner-1");
    const response = await f.service.respond(turn("白色，2岁", "other-0"), "owner-1");
    const state = await f.services.readConversation("conversation-1", "owner-1");
    expect(state.petDrafts[0].fields).toMatchObject({ taboos: "没有" });
    expect(response.question).toContain("注意事项");
  });
  it("recognizes a natural care request using validated extraction rather than a second narrow regex", async () => {
    const f = fixture();
    const response = await f.service.respond(turn("请照顾我家的猫，2030-01-02 09:00到10:00，价格80元。"), "owner-1");
    const card = response.cards.find((item) => item.kind === "REQUEST_CONFIRM");
    expect(card?.data).toMatchObject({ known: { serviceType: "PET_HOME_VISIT", budgetCents: 8000 } });
    expect(response.question).toBeDefined();
  });
  it("persists only parsed drafts against A's pre-authorized real request ID", async () => {
    const f = fixture({ requestId: "request-1", orderId: "order-1" });
    await f.service.respond(turn("请上门喂猫，2030-01-02 09:00开始，服务60分钟，预算70元。"), "owner-1");
    expect(f.services.parsedRequests.get("request-1")?.known.budgetCents).toBe(7000);
    expect(f.services.parsedRequests.get("request-1")?.requestId).toBe("request-1");
    expect(f.services.createdPets.size).toBe(0);
  });
  it("declines an unsupported service without producing confirmable cards", async () => {
    const f = fixture(); const response = await f.service.respond(turn("明天帮我寄养，预算100元。"), "owner-1");
    expect(response.unsupportedService).toBe(true); expect(response.text).toContain("上门"); expect(response.text).not.toContain("不支持");
    expect(response.cards).toEqual([]); expect(f.services.createdPets.size).toBe(0);
  });
  it("treats feeding a dog as an in-scope request: draft cards, pet-first follow-up and the missing items", async () => {
    const feedingDog = await fixture().service.respond(turn("我要喂狗"), "owner-1");
    expect(feedingDog.unsupportedService).toBe(false);
    const petCard = feedingDog.cards.find((card) => card.kind === "PET_PROFILE_CONFIRM");
    expect(petCard?.data).toMatchObject({ fields: { species: "狗" } });
    expect(feedingDog.cards.find((card) => card.kind === "REQUEST_CONFIRM")?.data).toMatchObject({ known: { serviceType: "PET_HOME_VISIT" } });
    expect(feedingDog.question).toContain("禁忌");
    const dogRequest = feedingDog.cards.find((card) => card.kind === "REQUEST_CONFIRM");
    expect(dogRequest?.data).toMatchObject({ missingRequired: expect.arrayContaining(["preferredStart", "serviceAddressRef"]) });
  });
  it("streams status then validated text/cards, and never emits done after a domain failure", async () => {
    const f = fixture(); const events: ConversationStreamEvent[] = [];
    for await (const event of f.service.stream(turn(twoCats), "owner-1")) events.push(event);
    expect(events[0].type).toBe("status"); expect(events.filter((item) => item.type === "card")).toHaveLength(2); expect(events.at(-1)?.type).toBe("done");
    const done = events.at(-1); if (done?.type !== "done") throw new Error("Expected completion");
    expect(events.filter((item) => item.type === "text").map((item) => item.type === "text" ? item.delta : "").join("")).toBe(done.response.text);
    const g = fixture(); g.services.saveConversation = vi.fn(async () => { throw new Error("private database error"); });
    const failed: ConversationStreamEvent[] = []; for await (const item of g.service.stream(turn(twoCats), "owner-1")) failed.push(item);
    expect(failed.at(-1)).toEqual({ type: "error", code: "CONVERSATION_FAILED" }); expect(failed.some((item) => item.type === "done")).toBe(false);
    expect(JSON.stringify(failed)).not.toContain("private database error");
  });
  it("uses A's original request and retains known fields over tool-driven follow-up turns", async () => {
    const f = fixture();
    const services = new MemoryConversationDomainServices([], [{ requestId: "request-1", orderId: "order-1", ownerId: "owner-1",
      rawText: "需要猫咪上门照护，预算80元。", context: f.state.context,
    }]);
    const parse = createParseRequestTool(services, createLlmAdapter({ env: { AI_MODE: "fake" } }));
    const execution = { event: { eventId: "event-1", orderId: "order-1", actorId: "owner-1", traceId: "trace-1", type: "REQUEST_CREATED" as const },
      context: { order: { orderId: "order-1", source: "MERCHANT_OWNED" as const, ownerId: "owner-1", petId: "pet-1", status: "DRAFT" as const } }, idempotencyKey: "parse-1",
    };
    await parse({ orderId: "order-1", requestId: "request-1", rawText: "模型伪造预算999元" }, execution);
    expect(services.parsedRequests.get("request-1")?.known.budgetCents).toBe(8000);
    services.setRequestMessage("request-1", "owner-1", "2030年1月2日9点到10点");
    await parse({ orderId: "order-1", requestId: "request-1", rawText: "另一个模型伪造文本" }, { ...execution, idempotencyKey: "parse-2" });
    expect(services.parsedRequests.get("request-1")?.known).toMatchObject({ serviceType: "PET_HOME_VISIT", budgetCents: 8000, preferredStart: "2030-01-02T09:00:00+08:00" });
    await expect(parse({ orderId: "other-order", requestId: "request-1", rawText: "" }, execution)).rejects.toThrow("REQUEST_SOURCE_SCOPE_MISMATCH");
    services.setRequestMessage("request-1", "owner-1", "明天帮我寄养，预算100元");
    await expect(parse({ orderId: "order-1", requestId: "request-1", rawText: "" }, { ...execution, idempotencyKey: "parse-3" })).rejects.toThrow("UNSUPPORTED_SERVICE_OUT_OF_SCOPE");
    expect(services.parsedRequests.get("request-1")?.known.budgetCents).toBe(8000);
  });
});
