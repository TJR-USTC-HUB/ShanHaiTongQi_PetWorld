import { describe, expect, it } from "vitest";
import { personalizedCareContractSchema } from "@/lib/contracts";
import { detectGroomingItems, detectServiceType } from "@/lib/contracts/service-type";
import { buildCareContractTemplate, walkExpectation } from "@/server/ai/care-contract";
import { extractWithRules } from "@/server/ai/conversation-extractor";
import { careInput } from "./fixtures/b3";

const ctx = { referenceTime: "2026-11-15T12:00:00Z", pets: [], known: {}, sourceSpans: [] };

describe("洗护美容、遛狗：服务类型识别", () => {
  it("关键词 → 服务类型与项目", () => {
    expect(detectServiceType("帮我遛狗")).toBe("DOG_WALKING");
    expect(detectServiceType("带狗狗出去散步")).toBe("DOG_WALKING");
    expect(detectServiceType("想给它洗澡")).toBe("PET_GROOMING");
    expect(detectServiceType("要剪毛")).toBe("PET_GROOMING");
    expect(detectServiceType("明天上门喂猫")).toBeUndefined();
    expect(detectGroomingItems("洗澡加剪毛，再剪指甲")).toEqual(["洗澡", "剪毛", "剪指甲"]);
    expect(detectGroomingItems("想做个洗护")).toEqual(["洗澡"]);
  });
  it("规则提取：洗澡/美容/剪毛/遛狗不再被判为不支持；寄养仍不支持", () => {
    const groom = extractWithRules({ message: "我是一只小喵咪，英短，怕生，想要给他洗护，再下周二", context: ctx });
    expect(groom.unsupportedService).toBe(false);
    expect(groom.request.known).toMatchObject({ serviceType: "PET_GROOMING", serviceItems: ["洗澡"] });
    const trim = extractWithRules({ message: "我家狗狗想洗澡剪毛，明天上午9点，预算200元", context: ctx });
    expect(trim.request.known).toMatchObject({ serviceType: "PET_GROOMING", serviceItems: ["洗澡", "剪毛"] });
    const walk = extractWithRules({ message: "帮我遛狗，明天下午3点到4点，预算50元", context: ctx });
    expect(walk.unsupportedService).toBe(false);
    expect(walk.request.known).toMatchObject({ serviceType: "DOG_WALKING", durationMinutes: 60 });
    expect(extractWithRules({ message: "想寄养一周", context: ctx }).unsupportedService).toBe(true);
  });
});

function input(serviceType: "PET_GROOMING" | "DOG_WALKING", extraKnown: Record<string, unknown> = {}, extraSpans: Array<Record<string, string>> = []) {
  const base = careInput({ pet: { petId: "pet-care-1", name: "豆豆", species: "狗", color: "黄色", personality: "亲人" } });
  return careInput({
    pet: base.pet,
    request: { ...base.request, known: { ...base.request.known, serviceType, durationMinutes: 60, ...extraKnown },
      sourceSpans: [...base.request.sourceSpans.filter((span) => span.field !== "serviceType"), { field: "serviceType", text: serviceType === "PET_GROOMING" ? "洗澡" : "遛狗", source: "owner_message" },
        { field: "durationMinutes", text: "9点到10点", source: "owner_message" }, ...extraSpans] },
    provider: { ...base.provider!, serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"], taskCodes: ["CHECKIN", "OBSERVE", "BATH", "GROOM", "TRIM", "WALK", "CHECKOUT"] },
  });
}

describe("洗护美容、遛狗：协议任务与核验项", () => {
  it("洗澡 + 剪毛：每个项目一个任务，前后各一张照片，并带“前后对比”核验项", () => {
    const draft = buildCareContractTemplate(input("PET_GROOMING", { serviceItems: ["洗澡", "剪毛"] }, [{ field: "serviceItems", text: "洗澡剪毛", source: "owner_message" }]));
    expect(personalizedCareContractSchema.safeParse(draft).success).toBe(true);
    expect(draft.serviceType).toBe("PET_GROOMING");
    expect(draft.tasks.map((task) => task.code)).toEqual(["CHECKIN", "BATH", "TRIM", "OBSERVE", "CHECKOUT"]);
    for (const code of ["BATH", "TRIM"]) {
      const task = draft.tasks.find((item) => item.code === code)!;
      expect(task.requiredEvidence).toEqual(["BEFORE", "AFTER"]);
      expect(task.checks?.map((item) => item.capability)).toEqual(["PHOTO_CAPTURE", "PHOTO_CAPTURE", "PHOTO_COMPARE"]);
    }
    expect(draft.tasks.find((task) => task.code === "TRIM")!.checks!.at(-1)!.params).toMatchObject({ expectation: "SHORTER" });
    expect(draft.tasks.find((task) => task.code === "BATH")!.checks!.at(-1)!.params).toMatchObject({ expectation: "CLEANER" });
    expect(draft.tasks.some((task) => task.code === "FEED" || task.code === "WATER")).toBe(false);
  });
  it("没写具体项目的洗护默认洗澡；美容造型/剪指甲/梳毛归到美容造型任务", () => {
    expect(buildCareContractTemplate(input("PET_GROOMING")).tasks.map((task) => task.code)).toEqual(["CHECKIN", "BATH", "OBSERVE", "CHECKOUT"]);
    const draft = buildCareContractTemplate(input("PET_GROOMING", { serviceItems: ["美容造型", "剪指甲"] }, [{ field: "serviceItems", text: "美容剪指甲", source: "owner_message" }]));
    expect(draft.tasks.map((task) => task.code)).toEqual(["CHECKIN", "GROOM", "OBSERVE", "CHECKOUT"]);
  });
  it("遛狗：WALK 任务要求轨迹，最低时长/距离随约定时长；只适用于狗", () => {
    const draft = buildCareContractTemplate(input("DOG_WALKING"));
    expect(personalizedCareContractSchema.safeParse(draft).success).toBe(true);
    expect(draft.tasks.map((task) => task.code)).toEqual(["CHECKIN", "WALK", "OBSERVE", "CHECKOUT"]);
    const walk = draft.tasks.find((task) => task.code === "WALK")!;
    expect(walk.evidenceRequirements).toEqual(["WALK_TRACK_DATA"]);
    expect(walk.requiredEvidence).toEqual([]);
    expect(walk.checks).toHaveLength(1);
    expect(walk.checks![0]).toMatchObject({ capability: "WALK_TRACK", params: walkExpectation(60) });
    expect(walkExpectation(60)).toEqual({ minMinutes: 48, minMeters: 1440 });
    expect(walkExpectation(5)).toEqual({ minMinutes: 10, minMeters: 300 });
    const cat = careInput({ pet: { petId: "pet-care-1", name: "年糕", species: "猫" } });
    const catWalk = buildCareContractTemplate({ ...input("DOG_WALKING"), pet: cat.pet });
    expect(catWalk.conflicts.some((item) => item.code === "UNSUPPORTED_SERVICE")).toBe(true);
  });
  it("服务方没声明洗护/遛狗就要双方确认服务范围", () => {
    const only = input("PET_GROOMING"); only.provider = { ...only.provider!, serviceTypes: ["PET_HOME_VISIT"] };
    expect(buildCareContractTemplate(only).conflicts.some((item) => item.code === "PROVIDER_SERVICE_SCOPE")).toBe(true);
  });
});

describe("中文说法的时间、更多宠物种类", () => {
  // 2026-11-18 是周三（东八区）：下周二 = 11-24，本周五 = 11-20，明天 = 11-19
  const sunday = { referenceTime: "2026-11-18T04:00:00Z", pets: [], known: {}, sourceSpans: [] };
  it("下周二早上八点 / 周五晚上八点半 / 明天十二点", () => {
    expect(extractWithRules({ message: "要给他洗澡，下周二早上八点", context: sunday }).request.known.preferredStart).toBe("2026-11-24T08:00:00+08:00");
    expect(extractWithRules({ message: "遛狗，本周五晚上八点半到九点半", context: sunday }).request.known).toMatchObject({ preferredStart: "2026-11-20T20:30:00+08:00", durationMinutes: 60 });
    expect(extractWithRules({ message: "明天十二点来喂猫", context: sunday }).request.known.preferredStart).toBe("2026-11-19T12:00:00+08:00");
  });
  it("只说了日期没说几点：记下日期原话，追问只问几点", () => {
    const result = extractWithRules({ message: "我是一只小喵咪，英短，怕生，想要给他洗护，再下周二", context: sunday });
    expect(result.request.known).not.toHaveProperty("preferredStart");
    expect(result.request.sourceSpans.find((span) => span.field === "preferredDateText")?.text).toBe("下周二");
  });
  it("更多种类：蛇、刺猬、雪貂、乌龟、鸽子；词表外的“我有一只巨蜥”也能记", () => {
    for (const [message, species] of [["我有一条蛇，叫小青", "蛇"], ["我有只刺猬叫球球", "刺猬"], ["我养了一只雪貂，叫闪电", "雪貂"], ["我有一只乌龟，叫慢慢", "乌龟"]] as const) {
      const [pet] = extractWithRules({ message, context: ctx }).pets;
      expect(pet?.fields.species, message).toBe(species);
    }
    const [lizard] = extractWithRules({ message: "我有一只巨蜥，叫哥斯拉", context: ctx }).pets;
    expect(lizard.fields).toMatchObject({ species: "巨蜥", name: "哥斯拉" });
  });
  it("喂鸡肉粮不会把“鸡”当成宠物", () => {
    expect(extractWithRules({ message: "每次喂鸡肉粮50克", context: ctx }).pets).toEqual([]);
  });
});

describe("快捷选项的值都能被提取规则识别", () => {
  const wed = { referenceTime: "2026-11-18T04:00:00Z", pets: [{ petId: "p1", name: "奶糖", species: "猫" }], known: {}, sourceSpans: [] };
  it("时间选项、其他时间（日期时间输入）、预算、时长、宠物", () => {
    expect(extractWithRules({ message: "明天下午2点", context: wed }).request.known.preferredStart).toBe("2026-11-19T14:00:00+08:00");
    expect(extractWithRules({ message: "明天晚上7点", context: wed }).request.known.preferredStart).toBe("2026-11-19T19:00:00+08:00");
    expect(extractWithRules({ message: "2026年11月25日15:30开始", context: wed }).request.known.preferredStart).toBe("2026-11-25T15:30:00+08:00");
    expect(extractWithRules({ message: "预算100元", context: wed }).request.known.budgetCents).toBe(10000);
    expect(extractWithRules({ message: "服务1小时", context: wed }).request.known.durationMinutes).toBe(60);
    expect(extractWithRules({ message: "服务45分钟", context: wed }).request.known.durationMinutes).toBe(45);
    expect(extractWithRules({ message: "给奶糖", context: wed }).request.known.petId).toBe("p1");
  });
});

describe("多只同物种宠物：默认都照护，不再追问“哪只”", () => {
  const dog = (petId: string, name: string) => ({ petId, name, species: "狗" });
  const base = { referenceTime: "2026-11-15T12:00:00Z", known: {}, sourceSpans: [] };
  it("名下两只狗，没点名：只说时间/预算也默认两只都照护", () => {
    const result = extractWithRules({ message: "明天下午2点，预算100元", context: { ...base, known: { serviceType: "PET_HOME_VISIT" }, sourceSpans: [{ field: "serviceType", text: "喂狗", source: "owner_message" }], pets: [dog("p1", "斑点"), dog("p2", "黑色")] } as never });
    expect(result.request.known).toMatchObject({ petId: "p1", petIds: ["p1", "p2"] });
  });
  it("请求里说了只数以只数为准：说“两只狗”且档案正好两只 → 两只；说“一只狗”而档案有两只 → 不替主人猜", () => {
    const pets = [dog("p1", "斑点"), dog("p2", "黑色")];
    const two = extractWithRules({ message: "我有两只狗，明天下午2点上门喂，预算100元", context: { ...base, pets } as never });
    expect(two.request.known).toMatchObject({ petIds: ["p1", "p2"] });
    const one = extractWithRules({ message: "帮我喂一只狗，明天下午2点，预算100元", context: { ...base, pets } as never });
    expect((one.request.known as Record<string, unknown>).petIds).toBeUndefined();
    expect((one.request.known as Record<string, unknown>).petId).toBeUndefined();
  });
  it("点了名字就只照护那一只；一猫一狗的混合家庭仍要选", () => {
    const named = extractWithRules({ message: "帮我喂斑点，明天下午2点", context: { ...base, pets: [dog("p1", "斑点"), dog("p2", "黑色")] } as never });
    expect(named.request.known).toMatchObject({ petId: "p1" });
    expect((named.request.known as Record<string, unknown>).petIds).toBeUndefined();
    const mixed = extractWithRules({ message: "明天下午2点上门照护，预算100元", context: { ...base, pets: [dog("p1", "斑点"), { petId: "p3", name: "咪咪", species: "猫" }] } as never });
    expect((mixed.request.known as Record<string, unknown>).petId).toBeUndefined();
  });
});
