import { describe, expect, it } from "vitest";
import { buildCareContractTemplate } from "@/server/ai/care-contract";
import { careInput } from "./fixtures/b3";

function feedingOverride() {
  const source = { kind: "request" as const, recordId: "request-care-1", field: "feedingOverride", text: "本次指定示例成猫粮，每次40克" };
  return { foodBrand: { value: "示例成猫粮", source }, amountG: { value: 40, source } };
}

describe("本次喂食资料的来源与冲突", () => {
  it("uses authenticated order input without attributing it to the profile", () => {
    const draft = buildCareContractTemplate(careInput({ feedingOverride: feedingOverride() }));
    const feed = draft.tasks.find((task) => task.code === "FEED")!;
    expect(feed.instruction).toContain("示例成猫粮");
    expect(feed.instruction).toContain("40g");
    expect(draft.specialInstructions.find((item) => item.id === "food-brand")?.sources[0]).toMatchObject({ kind: "request", recordId: "request-care-1" });
    expect(draft.conflicts).toEqual([]);
  });

  it("rejects a source from a different order or an invented profile source", () => {
    const foreign = feedingOverride();
    foreign.foodBrand.source.recordId = "another-order";
    expect(() => careInput({ feedingOverride: foreign })).toThrow();
    const forged = { foodBrand: { ...feedingOverride().foodBrand, source: { ...feedingOverride().foodBrand.source, kind: "pet_profile", recordId: "pet-care-1" } } };
    expect(() => careInput({ feedingOverride: forged })).toThrow();
  });

  it("retains incompatible profile food and quantity as unresolved facts", () => {
    const input = careInput();
    const draft = buildCareContractTemplate(careInput({ pet: { ...input.pet, feeding: { foodBrand: "档案猫粮", amountG: 30 } }, feedingOverride: feedingOverride() }));
    expect(draft.conflicts.map((item) => item.code)).toEqual(expect.arrayContaining(["FOOD_BRAND_CONFLICT", "FEED_AMOUNT_CONFLICT"]));
    expect(draft.tasks.find((task) => task.code === "FEED")?.instruction).toContain("投喂量冲突");
  });

  it("does not accept a numeric quantity that is missing from its source", () => {
    const invalid = feedingOverride();
    invalid.amountG.source = { ...invalid.amountG.source, text: "示例成猫粮，份量未提供" };
    expect(() => careInput({ feedingOverride: invalid })).toThrow();
  });
});
