import { describe, expect, it } from "vitest";
import { nearestServiceDistrict } from "@/lib/contracts/service-address";
import { isHomeVisitService, normalizeSpecies, providerCoversService, providerCoversSpecies, speciesKind } from "@/lib/contracts/service-type";
import { personalizedCareContractSchema, type ConversationContext } from "@/lib/contracts";
import { buildCareContractTemplate } from "@/server/ai/care-contract";
import { extractConversation, extractWithRules } from "@/server/ai/conversation-extractor";
import type { LlmAdapter } from "@/server/ai/llm";
import { careInput } from "./fixtures/b3";

const context: ConversationContext = { referenceTime: "2030-01-01T00:00:00+08:00", pets: [], known: {}, sourceSpans: [] };
function model(content: string): LlmAdapter {
  return {
    mode: "real",
    complete: async () => ({ mode: "real", content, toolCalls: [], finishReason: "stop" }),
  } as unknown as LlmAdapter;
}
const planFor = (species: string, name = "测试宠物") => {
  const base = careInput();
  return buildCareContractTemplate(careInput({ pet: { ...base.pet, species, name, catCount: undefined }, order: { ...base.order, serviceType: "PET_HOME_VISIT" }, request: { ...base.request, known: { ...base.request.known, serviceType: "PET_HOME_VISIT" } } }));
};

describe("species and service type are open, not cat-only", () => {
  it("accepts the three services (+ legacy CAT_HOME_VISIT), nothing else", () => {
    expect(isHomeVisitService("PET_HOME_VISIT")).toBe(true);
    expect(isHomeVisitService("CAT_HOME_VISIT")).toBe(true);
    expect(isHomeVisitService("DOG_WALKING")).toBe(true);
    expect(isHomeVisitService("PET_GROOMING")).toBe(true);
    expect(isHomeVisitService("BOARDING")).toBe(false);
    // 洗护和遛狗需要服务方明确声明，不会被上门喂养的资质顺带覆盖
    expect(providerCoversService(["PET_HOME_VISIT"], "PET_GROOMING")).toBe(false);
    expect(providerCoversService(["PET_HOME_VISIT"], "DOG_WALKING")).toBe(false);
    expect(providerCoversService(["PET_HOME_VISIT", "DOG_WALKING"], "DOG_WALKING")).toBe(true);
    expect(providerCoversService(["CAT_HOME_VISIT"], "PET_HOME_VISIT")).toBe(true);
    expect(providerCoversService(["PET_HOME_VISIT"], "CAT_HOME_VISIT")).toBe(true);
    expect(providerCoversService(["boarding"], "PET_HOME_VISIT")).toBe(false);
  });
  it("normalizes known species groups and keeps unknown species as the owner wrote them", () => {
    expect(normalizeSpecies("猫咪")).toBe("猫"); expect(normalizeSpecies("狗狗")).toBe("狗"); expect(normalizeSpecies("玄凤鹦鹉")).toBe("玄凤鹦鹉"); expect(normalizeSpecies("小鸟")).toBe("鸟"); expect(normalizeSpecies("斗鱼")).toBe("斗鱼"); expect(normalizeSpecies("热带鱼")).toBe("鱼"); expect(normalizeSpecies("小浣熊")).toBe("浣熊");
    expect(normalizeSpecies("锦鲤")).toBe("锦鲤"); expect(normalizeSpecies("荷兰猪")).toBe("豚鼠"); expect(normalizeSpecies("刺猬")).toBe("刺猬");
    expect(normalizeSpecies("  ")).toBeUndefined(); expect(speciesKind("刺猬")).toBe("other"); expect(speciesKind("金鱼")).toBe("fish");
    expect(providerCoversSpecies(["猫咪", "鹦鹉"], "鸟")).toBe(true); expect(providerCoversSpecies(["鸟"], "鹦鹉")).toBe(true); expect(providerCoversSpecies(["鱼"], "斗鱼")).toBe(true); expect(providerCoversSpecies(["鹦鹉"], "八哥")).toBe(false); expect(providerCoversSpecies(["猫"], "狗")).toBe(false);
  });
});

describe("the care plan follows the species while keeping the same evidence framework", () => {
  it("dog: no litter task, bowl photo, still check-in/feed/water/observe/check-out", () => {
    const plan = planFor("狗");
    expect(plan.tasks.map((task) => task.code)).toEqual(["CHECKIN", "FEED", "WATER", "OBSERVE", "CHECKOUT"]);
    expect(plan.conflicts).toEqual([]); expect(plan.serviceType).toBe("PET_HOME_VISIT");
    expect(JSON.stringify(plan.tasks.find((task) => task.code === "FEED")?.checks)).toContain("狗粮");
    expect(() => personalizedCareContractSchema.parse(plan)).not.toThrow();
  });
  it("bird: litter becomes cage-tray cleaning with before/after photos", () => {
    const plan = planFor("鹦鹉"); const tray = plan.tasks.find((task) => task.code === "LITTER");
    expect(tray?.title).toBe("清理笼底粪盘"); expect(tray?.requiredEvidence).toEqual(["BEFORE", "AFTER"]);
    expect(JSON.stringify(plan.tasks.find((task) => task.code === "FEED")?.checks)).toContain("食罐");
  });
  it("fish: water task becomes water-quality check and change; no litter; no medicine", () => {
    const plan = planFor("金鱼");
    expect(plan.tasks.map((task) => task.code)).toEqual(["CHECKIN", "FEED", "WATER", "OBSERVE", "CHECKOUT"]);
    const water = plan.tasks.find((task) => task.code === "WATER");
    expect(water?.title).toBe("检查水质并换水"); expect(water?.instruction).toContain("不自行投放药剂");
  });
  it("an unlisted species still gets a generic, checkable plan instead of a rejection", () => {
    const plan = planFor("刺猬");
    expect(plan.conflicts).toEqual([]); expect(plan.tasks.map((task) => task.code)).toContain("FEED");
  });
  it("cat plan is unchanged (legacy value still accepted)", () => {
    expect(buildCareContractTemplate(careInput()).tasks.map((task) => task.code)).toEqual(["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "CHECKOUT"]);
  });
});

describe("service scope is judged by the model; rules only back it up when no model is available", () => {
  it("rules: feeding a dog is a request, a pet mentioned as food is not a pet", () => {
    const dog = extractWithRules({ message: "帮我喂狗", context });
    expect(dog.unsupportedService).toBe(false); expect(dog.request.known.serviceType).toBe("PET_HOME_VISIT");
    const food = extractWithRules({ message: "我的猫叫奶糖，是一只橘猫，3岁，每次吃35克猫粮，禁忌是不能吃鱼。", context });
    expect(food.pets).toHaveLength(1); expect(food.pets[0].fields).toMatchObject({ name: "奶糖", taboos: "不能吃鱼" });
  });
  it("rules understand \"它叫X\" for any species, so a fallback turn does not ask for the name again", () => {
    const parrot = extractWithRules({ message: "帮我照顾我的鹦鹉，它叫小绿", context });
    expect(parrot.pets[0].fields).toMatchObject({ name: "小绿", species: "鹦鹉" });
    const dog = extractWithRules({ message: "我家狗狗叫豆豆，3岁，明天上午9点喂食", context });
    expect(dog.pets[0].fields).toMatchObject({ name: "豆豆", species: "狗", birthApprox: "3岁" });
    expect(dog.request.known).toMatchObject({ serviceType: "PET_HOME_VISIT", preferredStart: "2030-01-02T09:00:00+08:00" });
  });
  it("rules fallback still declines boarding when there is no model", () => {
    expect(extractWithRules({ message: "明天帮我寄养", context }).unsupportedService).toBe(true);
    expect(extractWithRules({ message: "想寄养两天", context }).unsupportedService).toBe(true);
  });
  it("model marks boarding as out of scope: no cards, no serviceType", async () => {
    const out = await extractConversation({ message: "明天帮我寄养，预算100元", context, adapter: model(JSON.stringify({ pets: [], request: { known: {}, sourceSpans: [] }, unsupportedService: true })) });
    expect(out.mode).toBe("real"); expect(out.unsupportedService).toBe(true); expect(out.request.known).not.toHaveProperty("serviceType"); expect(out.pets).toEqual([]);
  });
  it("model says in-scope: the rule regex no longer blocks (e.g. wording the regex used to catch)", async () => {
    const message = "我要喂狗";
    const out = await extractConversation({ message, context, adapter: model(JSON.stringify({ pets: [{ fields: { species: "狗" }, sourceSpans: [{ field: "species", text: "狗", source: "owner_message" }] }], request: { known: { serviceType: "PET_HOME_VISIT" }, sourceSpans: [{ field: "serviceType", text: "喂狗", source: "owner_message" }] }, unsupportedService: false })) });
    expect(out.unsupportedService).toBe(false); expect(out.request.known.serviceType).toBe("PET_HOME_VISIT");
  });
  it("model adds a species the rules do not know (parrot), only with an exact owner quote", async () => {
    const message = "帮我照顾我的鹦鹉，它叫小绿";
    const good = await extractConversation({ message, context, adapter: model(JSON.stringify({ pets: [{ fields: { name: "小绿", species: "鹦鹉" }, sourceSpans: [{ field: "name", text: "小绿", source: "owner_message" }, { field: "species", text: "鹦鹉", source: "owner_message" }] }], request: { known: { serviceType: "PET_HOME_VISIT" }, sourceSpans: [{ field: "serviceType", text: "照顾我的鹦鹉", source: "owner_message" }] }, unsupportedService: false })) });
    expect(good.mode).toBe("real"); expect(good.pets[0].fields).toMatchObject({ name: "小绿", species: "鹦鹉" }); expect(good.request.known.serviceType).toBe("PET_HOME_VISIT");
    const invented = await extractConversation({ message, context, adapter: model(JSON.stringify({ pets: [{ fields: { name: "小绿", species: "鹦鹉" }, sourceSpans: [{ field: "name", text: "小绿", source: "owner_message" }, { field: "species", text: "凤凰", source: "owner_message" }] }], request: { known: {}, sourceSpans: [] }, unsupportedService: false })) });
    expect(invented.mode).toBe("fake"); expect(invented.fallbackReason).toBeDefined();
  });
  it("model cannot invent a price or time the owner never said", async () => {
    const message = "帮我喂鹦鹉";
    const out = await extractConversation({ message, context, adapter: model(JSON.stringify({ pets: [], request: { known: { serviceType: "PET_HOME_VISIT", budgetCents: 999900 }, sourceSpans: [{ field: "serviceType", text: "喂鹦鹉", source: "owner_message" }, { field: "budgetCents", text: "喂鹦鹉", source: "owner_message" }] }, unsupportedService: false })) });
    expect(out.mode).toBe("fake"); expect(out.request.known).not.toHaveProperty("budgetCents");
  });
});

describe("browser location only decides the district", () => {
  it("maps coordinates to the nearest served district and refuses far-away places", () => {
    expect(nearestServiceDistrict(39.98, 116.31)).toBe("海淀区");
    expect(nearestServiceDistrict(39.92, 116.46)).toBe("朝阳区");
    expect(nearestServiceDistrict(31.23, 121.47)).toBeNull();
    expect(nearestServiceDistrict(Number.NaN, 116)).toBeNull();
  });
});
