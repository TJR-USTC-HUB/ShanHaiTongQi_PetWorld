import { describe, expect, it, vi } from "vitest";
import type { ConversationContext, ConversationExtraction, ExtractionResult } from "@/lib/contracts";
import { extractConversation, extractWithRules } from "@/server/ai/conversation-extractor";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";

const context: ConversationContext = { referenceTime: "2026-11-14T10:00:00+08:00", pets: [], known: {}, sourceSpans: [] };
const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic-model", supportsImages: false };
function model(content: string, capture?: (request: LlmRequest) => void): LlmAdapter {
  return { ...metadata,
    async complete(request) { capture?.(request); return { ...metadata, content, toolCalls: [], finishReason: "stop" }; },
    async *stream() { throw new Error("not used"); },
  };
}
function bare(result: ExtractionResult): ConversationExtraction {
  return { pets: result.pets, request: result.request, unsupportedService: result.unsupportedService };
}
const fake: LlmAdapter = { ...metadata, mode: "fake", fallbackReason: "MISSING_API_KEY", async complete() { throw new Error("must not call model"); }, async *stream() { throw new Error("must not call model"); } };

describe("B2 grounded conversation extraction", () => {
  it("produces different sourced drafts for new requests without inventing missing fields", async () => {
    const first = await extractConversation({ message: "需要2030年1月3日09:00到10:00猫咪上门照护，服务区域海淀区，预算96元。", context, adapter: fake });
    const second = await extractConversation({ message: "请安排2030-02-04 15:30到16:00猫咪上门照护，区域朝阳区，预算65元。", context, adapter: fake });
    expect(first.request.known).toMatchObject({ preferredStart: "2030-01-03T09:00:00+08:00", preferredEnd: "2030-01-03T10:00:00+08:00", durationMinutes: 60, district: "海淀区", budgetCents: 9600 });
    expect(second.request.known).toMatchObject({ preferredStart: "2030-02-04T15:30:00+08:00", durationMinutes: 30, district: "朝阳区", budgetCents: 6500 });
    expect(first.request.known).not.toHaveProperty("serviceAddressRef");
    expect(first.request.sourceSpans.find((span) => span.field === "budgetCents")).toMatchObject({ text: "预算96元", source: "owner_message" });
    expect(first.mode).toBe("fake");
  });
  it("keeps ambiguous time, absent location, and absent price unknown", () => {
    const result = extractWithRules({ message: "明天想找人上门喂猫，便宜点。", context });
    for (const field of ["preferredStart", "preferredEnd", "district", "budgetCents", "serviceAddressRef"]) expect(result.request.known).not.toHaveProperty(field);
  });
  it("recognizes a natural pet wording and leaves vague noon time for confirmation", () => {
    const petContext: ConversationContext = { ...context, pets: [{ petId: "pet-1", name: "奶糖", species: "猫" }] };
    const result = extractWithRules({ message: "我需要明天中午喂我的宠物", context: petContext });
    expect(result.request.known).toMatchObject({ serviceType: "PET_HOME_VISIT", petId: "pet-1" });
    expect(result.request.known).not.toHaveProperty("preferredStart");
  });
  it("recognizes hopeful feeding language as a service request and leaves missing facts unknown", () => {
    const result = extractWithRules({ message: "我希望喂猫，明天，20G", context });
    expect(result.request.known).toMatchObject({ serviceType: "PET_HOME_VISIT", feedingAmountG: 20 });
    expect(result.request.known).not.toHaveProperty("preferredStart");
    expect(result.request.known).not.toHaveProperty("serviceAddressRef");
  });
  it("resolves only explicit relative dates and clock times against the reference time", () => {
    const result = extractWithRules({ message: "明天下午3点到4点上门喂猫，预算80元。", context });
    expect(result.request.known).toMatchObject({ preferredStart: "2026-11-15T15:00:00+08:00", preferredEnd: "2026-11-15T16:00:00+08:00", durationMinutes: 60 });
  });
  it("rejects invalid dates or clock values rather than rolling them into another day", () => {
    expect(extractWithRules({ message: "2030-02-31 25:00上门喂猫", context }).request.known).not.toHaveProperty("preferredStart");
  });
  it("creates two independent pet drafts with each cat's own care facts", () => {
    const result = extractWithRules({ message: "我有两只猫：雪球是白猫，2岁，怕生，吃鸡肉粮，不能吃牛肉；豆沙是黑猫，4岁，亲人，吃鱼肉粮，不能吃鸡肉。", context });
    expect(result.pets).toHaveLength(2);
    expect(result.pets[0].fields).toMatchObject({ name: "雪球", species: "猫", color: "白", birthApprox: "2岁", personality: "怕生", diet: "吃鸡肉粮", taboos: "不能吃牛肉" });
    expect(result.pets[1].fields).toMatchObject({ name: "豆沙", species: "猫", color: "黑", birthApprox: "4岁", personality: "亲人", diet: "吃鱼肉粮", taboos: "不能吃鸡肉" });
    expect(result.pets[0].sourceSpans.some((span) => span.text.includes("豆沙"))).toBe(false);
  });
  it("extracts a named new cat without assigning user IDs or confirming it", () => {
    const result = extractWithRules({ message: "我的猫叫奶糖，是一只橘猫，3岁，性格温顺，每次吃35克猫粮，禁忌是不能吃鱼。", context });
    expect(result.pets[0].fields).toMatchObject({ name: "奶糖", species: "猫", color: "橘", birthApprox: "3岁", personality: "温顺", diet: "每次吃35克猫粮", taboos: "不能吃鱼" });
    expect(result.pets[0]).not.toHaveProperty("petId"); expect(result.pets[0]).not.toHaveProperty("confirmed");
  });
  it("keeps the color immediately before a cat's name so the next question is not redundant", () => {
    const result = extractWithRules({ message: "我有一只白色的猫叫奶糖，它有点怕生。", context });
    expect(result.pets[0].fields).toMatchObject({ name: "奶糖", species: "猫", color: "白色", personality: "怕生" });
    expect(result.pets[0].sourceSpans).toContainEqual({ field: "color", text: "白色的猫", source: "owner_message" });
  });
  it("continues a single explicitly selected active draft from a short follow-up", () => {
    const activeContext: ConversationContext = { ...context, activePet: { fields: { name: "奶糖", species: "猫" }, sourceSpans: [{ field: "name", text: "猫叫奶糖", source: "owner_message" }, { field: "species", text: "猫", source: "owner_message" }] } };
    const result = extractWithRules({ message: "白色", context: activeContext });
    expect(result.pets).toHaveLength(1); expect(result.pets[0].fields).toMatchObject({ name: "奶糖", species: "猫", color: "白色" });
    expect(result.request.known).not.toHaveProperty("petId");
  });
  it("fills only the server-selected field for bare name, food, taboo and care-note answers", () => {
    const previous = { fields: { species: "猫", color: "白色" }, sourceSpans: [{ field: "species", text: "一只猫", source: "owner_message" as const }, { field: "color", text: "白色", source: "owner_message" as const }] };
    for (const [askedField, answer] of [["name", "奶糖"], ["diet", "鸡肉粮"], ["taboos", "没有"], ["careNotes", "无"]] as const) {
      const result = extractWithRules({ message: answer, context: { ...context, activePet: { ...previous, askedField } } });
      expect(result.pets).toHaveLength(1);
      expect(result.pets[0].fields).toEqual({ ...previous.fields, [askedField]: answer });
      expect(result.pets[0].sourceSpans).toContainEqual({ field: askedField, text: answer, source: "owner_message" });
      for (const span of previous.sourceSpans) expect(result.pets[0].sourceSpans).toContainEqual(span);
      expect(result.request.known).not.toHaveProperty("petId");
    }
  });
  it("does not infer a different profile field from an answer to the selected question", () => {
    const previous = { fields: { name: "奶糖", species: "猫" }, sourceSpans: [{ field: "name", text: "猫叫奶糖", source: "owner_message" as const }, { field: "species", text: "猫", source: "owner_message" as const }] };
    const result = extractWithRules({ message: "3岁", context: { ...context, activePet: { ...previous, askedField: "color" } } });
    expect(result.pets[0]).toEqual(previous);
    const medicine = extractWithRules({ message: "每天吃药0.5克", context: { ...context, activePet: { ...previous, askedField: "diet" } } });
    expect(medicine.pets[0]).toEqual(previous);
  });
  it("does not treat a new service request or an explicit cat switch as an active-pet answer", () => {
    const activeContext: ConversationContext = { ...context, activePet: { fields: { name: "奶糖", species: "猫" }, sourceSpans: [{ field: "name", text: "猫叫奶糖", source: "owner_message" }, { field: "species", text: "猫", source: "owner_message" }], askedField: "careNotes" } };
    expect(extractWithRules({ message: "先安排明天09:00到10:00上门喂猫，预算80元", context: activeContext }).pets).toEqual([]);
    expect(extractWithRules({ message: "先说另外一只，它很怕生", context: activeContext }).pets).toEqual([]);
    const anonymous: ConversationContext = { ...activeContext, activePet: { ...activeContext.activePet!, fields: { species: "猫", careNotes: "原猫怕吹风" }, sourceSpans: [{ field: "species", text: "猫", source: "owner_message" }, { field: "careNotes", text: "原猫怕吹风", source: "owner_message" }], askedField: "name" } };
    const other = extractWithRules({ message: "另一只猫叫豆沙，是黑猫", context: anonymous });
    expect(other.pets[0].fields).toMatchObject({ name: "豆沙", color: "黑" });
    expect(other.pets[0].fields).not.toHaveProperty("careNotes");
    expect(other.pets[0].sourceSpans).not.toContainEqual({ field: "careNotes", text: "原猫怕吹风", source: "owner_message" });
  });
  it("inherits prior explicitly sourced request values and accepts a later price answer", () => {
    const prior: ConversationContext = { ...context, known: { serviceType: "CAT_HOME_VISIT", district: "海淀区" }, sourceSpans: [{ field: "serviceType", text: "猫咪上门照护", source: "owner_message" }, { field: "district", text: "海淀区", source: "owner_message" }] };
    expect(extractWithRules({ message: "预算是80元", context: prior }).request.known).toMatchObject({ serviceType: "CAT_HOME_VISIT", district: "海淀区", budgetCents: 8000 });
  });
  it("uses authorized pet IDs, profile values, quotes and opaque location references only from context", () => {
    const trusted: ConversationContext = { ...context, pets: [{ petId: "pet-authorized", name: "奶糖", species: "猫", diet: "每次40克" }], providerOffer: { budgetCents: 9900, sourceText: "商家明确报价99元" }, serviceAddressRef: "location-owner-selected" };
    const result = extractWithRules({ message: "请上门照护奶糖。", context: trusted });
    expect(result.pets).toHaveLength(0);
    expect(result.request.known).toMatchObject({ petId: "pet-authorized", budgetCents: 9900, feedingAmountG: 40, serviceAddressRef: "location-owner-selected" });
    expect(result.request.sourceSpans.find((span) => span.field === "budgetCents")?.source).toBe("provider_offer");
    expect(result.request.sourceSpans.find((span) => span.field === "feedingAmountG")?.source).toBe("pet_profile");
  });
  it("records health statements verbatim and does not add medical advice", () => {
    const result = extractWithRules({ message: "我的猫叫布丁，是白猫，主人说它对鸡肉过敏，不能吃鸡肉。", context });
    expect(result.pets[0].fields.healthNotes).toBe("主人说它对鸡肉过敏");
    expect(JSON.stringify(result)).not.toMatch(/建议服用|剂量|确诊|治疗方案/);
  });
  it("does not turn owner-mentioned medicine quantities into feeding instructions", () => {
    const result = extractWithRules({ message: "我的猫叫布丁，是白猫，需要上门照护，主人说它每天吃药0.5克。", context });
    expect(result.request.known).not.toHaveProperty("feedingAmountG");
    expect(result.pets[0].fields).not.toHaveProperty("diet");
    expect(result.pets[0].fields.healthNotes).toBe("主人说它每天吃药0.5克");
  });
  it("does not invent an afternoon end time when the owner explicitly says morning", () => {
    const result = extractWithRules({ message: "明天下午3点到上午4点上门喂猫", context });
    expect(result.request.known.preferredStart).toBe("2026-11-15T15:00:00+08:00");
    expect(result.request.known).not.toHaveProperty("preferredEnd");
  });
  it("marks unsupported services without silently turning them into cat home visits", () => {
    const result = extractWithRules({ message: "请安排2030年1月8日08:00到09:00寄养，预算68元。", context });
    expect(result.unsupportedService).toBe(true); expect(result.request.known).not.toHaveProperty("serviceType");
  });
  it("falls back safely on malformed, empty, timed out or failed model output", async () => {
    const message = "需要2030-01-03 09:00上门喂猫，预算80元。";
    for (const adapter of [model("{broken"), model(""), { ...model("{}"), complete: vi.fn(async () => { throw new Error("synthetic-private-error"); }) }]) {
      const result = await extractConversation({ message, context, adapter });
      expect(result.mode).toBe("fake"); expect(result.fallbackReason).toBeTruthy(); expect(result.request.known.budgetCents).toBe(8000);
      expect(JSON.stringify(result)).not.toContain("synthetic-private-error");
    }
  });
  it("retries one malformed model extraction before accepting a grounded result", async () => {
    const message = "需要2030-01-03 09:00到10:00上门喂猫，预算80元。";
    const candidate = bare(extractWithRules({ message, context }));
    let attempts = 0;
    const retrying: LlmAdapter = {
      ...metadata,
      async complete() {
        attempts += 1;
        return { ...metadata, content: attempts === 1 ? "{broken" : JSON.stringify(candidate), toolCalls: [], finishReason: "stop" as const };
      },
      async *stream() { throw new Error("not used"); },
    };
    const result = await extractConversation({ message, context, adapter: retrying });
    expect(attempts).toBe(2);
    expect(result.mode).toBe("real");
    expect(result.request.known.budgetCents).toBe(8000);
  });
  it("accepts an empty greeting extraction when only its empty source list is omitted", async () => {
    const greeting = await extractConversation({ message: "你好", context, adapter: model(JSON.stringify({ pets: [], request: { known: {} }, unsupportedService: false })) });
    expect(greeting.mode).toBe("real");
    expect(greeting.request.sourceSpans).toEqual([]);
    const missingProvenance = await extractConversation({ message: "需要上门喂猫", context, adapter: model(JSON.stringify({ pets: [], request: { known: { serviceType: "CAT_HOME_VISIT" } }, unsupportedService: false })) });
    expect(missingProvenance.mode).toBe("fake");
    expect(missingProvenance.fallbackReason).toBe("MODEL_SCHEMA_INVALID");
  });
  it("rejects model-hallucinated prices and unauthorized pet IDs", async () => {
    const message = "需要2030-01-03 09:00上门喂猫，预算80元。";
    const base = bare(extractWithRules({ message, context }));
    const fabricatedPrice = structuredClone(base); fabricatedPrice.request.known.budgetCents = 999000;
    const fabricatedPet = structuredClone(base); fabricatedPet.request.known.petId = "pet-not-authorized"; fabricatedPet.request.sourceSpans.push({ field: "petId", text: "猫", source: "owner_message" });
    for (const candidate of [fabricatedPrice, fabricatedPet]) {
      const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate)) });
      expect(result.mode).toBe("fake"); expect(result.fallbackReason).toBe("MODEL_UNGROUNDED_OUTPUT"); expect(result.request.known).not.toHaveProperty("petId"); expect(result.request.known.budgetCents).toBe(8000);
    }
  });
  it("rejects moving another cat's coat or age into a named pet", async () => {
    const message = "我有两只猫：雪球是白猫，2岁；豆沙是黑猫，4岁。";
    const candidate = bare(extractWithRules({ message, context }));
    candidate.pets[0].fields.color = "黑"; candidate.pets[0].fields.birthApprox = "4岁";
    candidate.pets[0].sourceSpans = candidate.pets[0].sourceSpans.map((span) => span.field === "color" ? { ...span, text: "黑猫" } : span.field === "birthApprox" ? { ...span, text: "4岁" } : span);
    const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate)) });
    expect(result.mode).toBe("fake"); expect(result.fallbackReason).toBe("MODEL_UNGROUNDED_OUTPUT");
    expect(result.pets[0].fields).toMatchObject({ color: "白", birthApprox: "2岁" });
  });
  it("rejects extra model-created pets rather than merely checking for missing known names", async () => {
    const message = "我的猫叫奶糖，是白猫。";
    const candidate = bare(extractWithRules({ message, context }));
    candidate.pets.push({ fields: { name: "虚构猫", species: "猫" }, sourceSpans: [{ field: "name", text: "虚构猫", source: "owner_message" }, { field: "species", text: "猫", source: "owner_message" }] });
    const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate)) });
    expect(result.mode).toBe("fake"); expect(result.pets).toHaveLength(1); expect(result.pets[0].fields.name).toBe("奶糖");
  });
  it("rejects extra or unanchored provenance even when no corresponding value was proposed", async () => {
    const message = "需要2030-01-03 09:00上门喂猫，预算80元。";
    const candidate = bare(extractWithRules({ message, context }));
    candidate.request.sourceSpans.push({ field: "district", text: "虚构地点", source: "owner_message" });
    const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate)) });
    expect(result.mode).toBe("fake"); expect(result.fallbackReason).toBe("MODEL_UNGROUNDED_OUTPUT");
    expect(JSON.stringify(result)).not.toContain("虚构地点");
    const petMessage = "我的猫叫奶糖，是白猫。";
    const pets = bare(extractWithRules({ message: petMessage, context }));
    pets.pets[0].sourceSpans.push({ field: "color", text: "不在输入中的白色", source: "owner_message" });
    expect((await extractConversation({ message: petMessage, context, adapter: model(JSON.stringify(pets)) })).mode).toBe("fake");
  });
  it("accepts a grounded model result while preserving server-only context data", async () => {
    const message = "需要2030-01-03 09:00到10:00猫咪上门照护，预算80元。";
    const trusted = { ...context, serviceAddressRef: "location-1" };
    const candidate = bare(extractWithRules({ message, context: trusted }));
    delete candidate.request.known.serviceAddressRef; candidate.request.sourceSpans = candidate.request.sourceSpans.filter((span) => span.field !== "serviceAddressRef");
    const result = await extractConversation({ message, context: trusted, adapter: model(JSON.stringify(candidate)) });
    expect(result.mode).toBe("real"); expect(result.request.known.serviceAddressRef).toBe("location-1");
  });
  it("does not leak a trusted opaque location reference through known-field provenance", async () => {
    const location = "location-owner-private-opaque";
    const trusted: ConversationContext = { ...context, serviceAddressRef: location, known: { serviceAddressRef: location }, sourceSpans: [{ field: "serviceAddressRef", text: location, source: "owner_message" }] };
    const message = "需要上门喂猫";
    const candidate = bare(extractWithRules({ message, context: trusted }));
    delete candidate.request.known.serviceAddressRef;
    candidate.request.sourceSpans = candidate.request.sourceSpans.filter((span) => span.field !== "serviceAddressRef");
    let requestText = "";
    const result = await extractConversation({ message, context: trusted, adapter: model(JSON.stringify(candidate), (request) => { requestText = JSON.stringify(request); }) });
    expect(requestText).not.toContain(location);
    expect(result.request.known.serviceAddressRef).toBe(location);
  });
  it("does not send or return residential addresses, phone numbers, door codes or credentials", async () => {
    const message = "需要上门喂猫，服务区域海淀区；地址：某某路123号；门禁：123456；电话13912345678；sk-synthetic-private-value。";
    let requestText = "";
    const candidate = bare(extractWithRules({ message, context }));
    const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate), (request) => { requestText = JSON.stringify(request); }) });
    const all = JSON.stringify(result) + requestText;
    for (const privateText of ["某某路123号", "123456", "13912345678", "sk-synthetic-private-value"]) expect(all).not.toContain(privateText);
    expect(result.request.known.district).toBe("海淀区");
  });
  it("redacts labeled building locations and room numbers from model payloads and results", async () => {
    const message = "请上门照护猫咪，服务地点是测试大厦A座1201室，电话13912345678，预算80元。";
    let requestText = "";
    const candidate = bare(extractWithRules({ message, context }));
    const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate), (request) => { requestText = JSON.stringify(request); }) });
    for (const secret of ["测试大厦", "A座", "1201室", "13912345678"]) expect(requestText + JSON.stringify(result)).not.toContain(secret);
    expect(result.request.known.budgetCents).toBe(8000);
  });
  it("retains district-only places, dates, food amounts and prices while redacting unlabeled buildings", async () => {
    const message = "需要2030年1月3日09:00到10:00上门喂猫，地点是海淀区，测试大厦A座1201室，每次喂35克猫粮，预算80元。";
    let requestText = "";
    const candidate = bare(extractWithRules({ message, context }));
    const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate), (request) => { requestText = JSON.stringify(request); }) });
    expect(result.request.known).toMatchObject({ district: "海淀区", preferredStart: "2030-01-03T09:00:00+08:00", preferredEnd: "2030-01-03T10:00:00+08:00", feedingAmountG: 35, budgetCents: 8000 });
    expect(requestText).toContain("2030年1月3日09:00到10:00");
    expect(requestText).toContain("35克"); expect(requestText).toContain("预算80元");
    for (const secret of ["测试大厦", "A座", "1201室"]) expect(requestText + JSON.stringify(result)).not.toContain(secret);
  });
  it("redacts space-separated and hyphen-separated mobile numbers from model requests", async () => {
    for (const phone of ["139 1234 5678", "139-1234-5678"]) {
      const message = `请上门照护猫咪，联系我 ${phone}，预算80元。`;
      let requestText = "";
      const candidate = bare(extractWithRules({ message, context }));
      const result = await extractConversation({ message, context, adapter: model(JSON.stringify(candidate), (request) => { requestText = JSON.stringify(request); }) });
      expect(requestText + JSON.stringify(result)).not.toContain(phone);
      expect(result.request.known.budgetCents).toBe(8000);
    }
  });
});

describe("带标签的宠物特征与“叫X的Y猫”名字", () => {
  const ctx = { referenceTime: "2026-11-15T12:00:00Z", pets: [], known: {}, sourceSpans: [] } as never;
  const message = "帮我喂猫，我有两只小猫一只叫奶牛的奶牛猫，一只叫年糕的中华田园猫性格 怕生、慢热 饮食 定时喂食、多喝水 偏好 熟悉环境后更放松 注意 肠胃敏感";
  it("名字取“的”之前，标签特征按标签拆开，只写一遍时两只都适用", () => {
    const result = extractWithRules({ message, context: ctx });
    expect(result.pets.map((pet) => pet.fields.name)).toEqual(["奶牛", "年糕"]);
    for (const pet of result.pets) expect(pet.fields).toMatchObject({ species: "猫", personality: "怕生、慢热", diet: "定时喂食、多喝水", careNotes: "熟悉环境后更放松", healthNotes: "肠胃敏感" });
    expect(result.pets[0].fields.color).toBe("奶牛");
    // 宠物特征不再重复进“特殊要求”
    expect(result.request.known.specialRequirements).toBeUndefined();
  });
  it("两只猫各写各的：前一只自己的特征不被后一只的标签特征覆盖，也不互相共用", () => {
    const result = extractWithRules({ message: "帮我喂猫，我有两只小猫一只叫奶牛的奶牛猫，活泼爱玩，不要喂零食，一只叫年糕的中华田园猫性格 怕生、慢热 饮食 定时喂食、多喝水 偏好 熟悉环境后更放松 注意 肠胃敏感，明天中午12点喂食", context: ctx });
    const [milk, cake] = result.pets.map((pet) => pet.fields);
    expect(milk).toMatchObject({ name: "奶牛", personality: "活泼爱玩", taboos: "不要喂零食" });
    expect(milk.diet).toBeUndefined(); expect(milk.healthNotes).toBeUndefined();
    expect(cake).toMatchObject({ name: "年糕", personality: "怕生、慢热", diet: "定时喂食、多喝水", careNotes: "熟悉环境后更放松", healthNotes: "肠胃敏感" });
    expect(result.request.known.preferredStart).toMatch(/T12:00:00\+08:00$/);
  });
});
