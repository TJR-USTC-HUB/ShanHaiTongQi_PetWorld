import { describe, expect, it } from "vitest";
import { loadB3Fixture, checkB3Fixture } from "../evals/b3-fixture";
import { buildCareContractTemplate, generateCareContract, validateCareContractSnapshot } from "@/server/ai/care-contract";
import { createLlmAdapter } from "@/server/ai/llm";
import { careInput, careModel, orderedModelResponse } from "./fixtures/b3";

describe("B3 repository customer/merchant fixture", () => {
  it("reads the published case and passes every requested expectation without fee calculation", () => {
    const fixture = loadB3Fixture();
    expect(fixture.source.path).toContain("客户需求与商户资料案例.md"); expect(fixture.source.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.foodBrand).toBe("佰萃成猫干粮"); expect(fixture.customer.pet.feeding?.amountG).toBe(40);
    const draft = buildCareContractTemplate(fixture.customer);
    const failures = checkB3Fixture(fixture.customer, draft, fixture).filter((check) => !check.passed).map((check) => check.name);
    expect(failures).toEqual([]);
    expect(draft.conflicts.every((item) => item.question.startsWith("待双方确认："))).toBe(true);
  });
  it("produces different feeding and observation instructions from a clearly labelled ordinary control", () => {
    const fixture = loadB3Fixture();
    const special = buildCareContractTemplate(fixture.customer), ordinary = buildCareContractTemplate(fixture.ordinary);
    for (const code of ["FEED", "OBSERVE"]) expect(special.tasks.find((task) => task.code === code)?.instruction).not.toBe(ordinary.tasks.find((task) => task.code === code)?.instruction);
    expect(special.specialInstructions).not.toEqual(ordinary.specialInstructions);
    expect(ordinary.tasks.find((task) => task.code === "FEED")?.instruction).not.toMatch(/40(?:g|克)/);
  });
  it("keeps fixture private fields out of protocol and captured model requests, including on fallback", async () => {
    const fixture = loadB3Fixture();
    for (const reply of [orderedModelResponse, () => "{bad"]) {
      const adapter = careModel(reply);
      const result = await generateCareContract(fixture.customer, adapter);
      expect(fixture.privateContentFree(result)).toBe(true); expect(fixture.privateContentFree(adapter.complete.mock.calls)).toBe(true);
      expect(checkB3Fixture(fixture.customer, result.draft, fixture).filter((check) => !check.passed).map((check) => check.name)).toEqual([]);
    }
  });
  it("grounds numeric count and choice breed answers in the case's profile fields", () => {
    const fixture = loadB3Fixture(); const draft = buildCareContractTemplate(fixture.customer);
    expect(() => validateCareContractSnapshot(draft, fixture.customer)).not.toThrow();
    const questions = draft.tasks.flatMap((task) => task.verificationQuestions ?? []);
    expect(questions).toHaveLength(2);
    expect(questions.map((question) => [question.kind, question.expectedAnswer, question.expectedSource.field])).toEqual([["number", 1, "catCount"], ["choice", "英国短毛猫", "breed"]]);
  });
  it("does not let requested extra photos contaminate later template instances", () => {
    const input = careInput(); input.request.known.specialRequirements = ["观察时拍一张照片"];
    input.request.sourceSpans.push({ field: "specialRequirements", text: "观察时拍一张照片", source: "owner_message" });
    expect(buildCareContractTemplate(input).tasks.find((task) => task.code === "OBSERVE")?.evidenceRequirements).toContain("IN_APP_IMAGE");
    const ordinary = buildCareContractTemplate(careInput());
    expect(ordinary.tasks.find((task) => task.code === "OBSERVE")?.evidenceRequirements).toEqual(["OBSERVATION_TEXT"]);
    expect(ordinary.tasks.find((task) => task.code === "OBSERVE")?.requiredEvidence).toEqual([]);
  });
  it("preserves actual case requirements in fake mode without any supplier key", async () => {
    const fixture = loadB3Fixture();
    const result = await generateCareContract(fixture.customer, createLlmAdapter({ env: {} }));
    expect(result).toMatchObject({ mode: "fake", modelAttempts: 0, fallbackReason: "MISSING_API_KEY" });
    expect(checkB3Fixture(fixture.customer, result.draft, fixture).every((check) => check.passed)).toBe(true);
  });
});
