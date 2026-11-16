import { describe, expect, it } from "vitest";
import { extractWithRules } from "@/server/ai/conversation-extractor";

const context = { referenceTime: "2026-11-15T12:00:00Z", pets: [], known: {}, sourceSpans: [] };
describe("没写名字的多只宠物：每只的特征都要记进各自的档案", () => {
  it("“我有两只狗：黑白斑点狗，亲人。黑狗怕生”", () => {
    const result = extractWithRules({ message: "我有两只狗：黑白斑点狗，亲人。黑狗怕生", context });
    expect(result.pets).toHaveLength(2);
    expect(result.pets[0].fields).toMatchObject({ species: "狗", color: "黑白斑点", personality: "亲人" });
    expect(result.pets[1].fields).toMatchObject({ species: "狗", color: "黑色", personality: "怕生" });
  });
  it("用“另一只”分隔也能拆开", () => {
    const result = extractWithRules({ message: "我有两只猫，一只白猫很亲人，另一只黑猫怕生", context });
    expect(result.pets).toHaveLength(2);
    expect(result.pets[1].fields.personality).toBe("怕生");
  });
  it("只说两只狗、没有描述：仍是两张只带物种的草稿", () => {
    const result = extractWithRules({ message: "我有两只狗", context });
    expect(result.pets).toHaveLength(2);
    expect(result.pets.every((pet) => pet.fields.species === "狗" && !pet.fields.personality)).toBe(true);
  });
});

describe("名字里带物种字不能影响物种识别", () => {
  const ctx = { referenceTime: "2026-11-15T12:00:00Z", pets: [], known: {}, sourceSpans: [] };
  it("鹦鹉，名字叫鲨鱼 → 鹦鹉（不是鱼）", () => {
    const [pet] = extractWithRules({ message: "我有只鹦鹉，名字叫鲨鱼，明天帮我喂一下", context: ctx }).pets;
    expect(pet.fields).toMatchObject({ name: "鲨鱼", species: "鹦鹉" });
  });
  it("一只叫小鱼的猫 → 猫", () => {
    const [pet] = extractWithRules({ message: "我有一只猫，名字叫小鱼，白色", context: ctx }).pets;
    expect(pet.fields).toMatchObject({ name: "小鱼", species: "猫" });
  });
});
