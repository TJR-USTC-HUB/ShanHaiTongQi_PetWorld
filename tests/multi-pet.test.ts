import { describe, expect, it } from "vitest";
import { buildCareContractTemplate, generateCareContract, hashCareContract, validateCareContractSnapshot } from "@/server/ai/care-contract";
import { personalizedCareContractSchema } from "@/lib/contracts";
import { careInput } from "./fixtures/b3";

/** 一次发布、一份规划：两只狗（斑点亲人、黑色怕生）→ 同一份协议里分别规划。 */
function twoDogs(overrides: Record<string, unknown> = {}) {
  const base = careInput();
  return careInput({
    order: { ...base.order, petId: "pet-care-1", serviceType: "PET_HOME_VISIT" },
    pet: { petId: "pet-care-1", name: "斑点", species: "狗", color: "白底黑斑", personality: "亲人，爱玩", diet: "常规狗粮" },
    extraPets: [{ petId: "pet-black", name: "黑色", species: "狗", color: "黑色", personality: "怕生", diet: "常规狗粮" }],
    request: { ...base.request, known: { ...base.request.known, serviceType: "PET_HOME_VISIT", petId: "pet-care-1" } },
    ...overrides,
  });
}
const task = (plan: ReturnType<typeof buildCareContractTemplate>, title: string) => plan.tasks.find((item) => item.title === title)!;

describe("多只宠物：一份协议，每只宠物一组任务", () => {
  const plan = buildCareContractTemplate(twoDogs());
  it("到场签到、终检签退共用；每只狗各有喂食、换水、观察；狗没有清理猫砂", () => {
    expect(plan.tasks.map((item) => item.title)).toEqual([
      "到场签到", "喂狗1（斑点）", "换水1（斑点）", "观察1（斑点）", "喂狗2（黑色）", "换水2（黑色）", "观察2（黑色）", "终检并签退",
    ]);
    expect(plan.tasks.filter((item) => item.code === "CHECKIN")).toHaveLength(1);
    expect(plan.tasks.map((item) => item.code)).not.toContain("LITTER");
    expect(task(plan, "喂狗1（斑点）").subject).toEqual({ petId: "pet-care-1", name: "斑点" });
    expect(task(plan, "喂狗2（黑色）").subject).toEqual({ petId: "pet-black", name: "黑色" });
    expect(plan.pets?.map((item) => item.name)).toEqual(["斑点", "黑色"]);
  });
  it("怕生的黑色被特化：喂食保持距离、观察不强行接触、有禁止项；亲人的斑点没有", () => {
    expect(task(plan, "喂狗2（黑色）").instruction).toContain("保持距离");
    expect(task(plan, "观察2（黑色）").instruction).toContain("不强行抱起");
    expect(task(plan, "喂狗1（斑点）").instruction).not.toContain("保持距离");
    expect(task(plan, "观察1（斑点）").instruction).not.toContain("不强行抱起");
    expect((plan.prohibitions ?? []).map((item) => item.text).join("|")).toContain("黑色：禁止强行抱起");
    expect((plan.prohibitions ?? []).map((item) => item.text).join("|")).not.toContain("斑点：");
    // 每条个性化内容的来源指向这只宠物自己的档案
    const shy = plan.specialInstructions.find((item) => item.id.endsWith(":shy"))!;
    expect(shy.sources).toEqual([{ kind: "pet_profile", recordId: "pet-black", field: "personality", text: "怕生" }]);
    expect(plan.pets?.find((item) => item.name === "黑色")?.highlights?.join("")).toContain("保持距离");
    expect(plan.pets?.find((item) => item.name === "斑点")?.highlights ?? []).toEqual([]);
  });
  it("核验项按对象区分，编号不重复；整份协议通过校验并可复核哈希", () => {
    const checkIds = plan.tasks.flatMap((item) => (item.checks ?? []).map((check) => check.id));
    expect(new Set(checkIds).size).toBe(checkIds.length);
    expect(checkIds.filter((id) => id.startsWith("FEED-PHOTO"))).toHaveLength(2);
    expect(() => personalizedCareContractSchema.parse(plan)).not.toThrow();
    expect(plan.contentHash).toBe(hashCareContract(plan));
    expect(() => validateCareContractSnapshot(plan, twoDogs())).not.toThrow();
  });
  it("单只宠物的协议完全不变（没有 subject、没有 pets）", () => {
    const single = buildCareContractTemplate(careInput());
    expect(single.tasks.every((item) => item.subject === undefined)).toBe(true);
    expect(single.pets).toBeUndefined();
    expect(single.tasks.map((item) => item.code)).toEqual(["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "CHECKOUT"]);
  });
  it("多只宠物只走规则模板，不让模型重排（任务代码重复，模型无法区分对象）", async () => {
    const result = await generateCareContract(twoDogs(), undefined);
    expect(result.draft.tasks).toHaveLength(8);
    expect(result.mode).toBe("fake");
  });
  it("同一代码的任务必须对象不同；缺少对象的重复任务被拒绝", () => {
    const broken = structuredClone(plan); broken.tasks.push({ ...broken.tasks[1], subject: broken.tasks[1].subject });
    expect(() => personalizedCareContractSchema.parse(broken)).toThrow();
  });
});

describe("多只宠物：主人在资料里填的食物品牌补给没有品牌的宠物", () => {
  const withAmount = (overrides: Record<string, unknown> = {}) => twoDogs({
    extraPets: [{ petId: "pet-black", name: "黑色", species: "狗", color: "黑色", personality: "怕生", diet: "每次30克猫粮" }], ...overrides });
  it("已知克数但没品牌 → 待确认品牌；填了订单级品牌后不再卡住", () => {
    const missing = buildCareContractTemplate(withAmount());
    expect(missing.conflicts.map((item) => item.code).some((code) => code.startsWith("MISSING_FOOD_BRAND"))).toBe(true);
    const filled = buildCareContractTemplate(withAmount({ feedingOverride: { foodBrand: { value: "家里现有的主粮", source: { kind: "request", field: "foodBrand", text: "家里现有的主粮", recordId: careInput().request.requestId } } } }));
    expect(filled.conflicts.map((item) => item.code).some((code) => code.startsWith("MISSING_FOOD_BRAND"))).toBe(false);
  });
});

describe("肠胃敏感写进计划：不换粮不加餐，体现这只宠物的个性化", () => {
  it("有“肠胃敏感”的宠物：喂食任务和要点带上，另一只没有", () => {
    const plan = buildCareContractTemplate(twoDogs({ extraPets: [{ petId: "pet-black", name: "年糕", species: "狗", color: "黑色", personality: "怕生", healthNotes: "肠胃敏感" }] }));
    expect(task(plan, "喂狗2（年糕）").instruction).toContain("肠胃敏感：不换粮、不加餐");
    expect(task(plan, "喂狗1（斑点）").instruction).not.toContain("肠胃敏感");
    expect(plan.pets?.find((item) => item.name === "年糕")?.highlights?.join("|")).toContain("肠胃敏感");
  });
});
