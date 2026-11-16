import { describe, expect, it } from "vitest";
import { CAPABILITY_REGISTRY, getEnabledCapabilities } from "@/lib/contracts/capabilities";
import { buildCareContractTemplate, validateCareContractCapabilities } from "@/server/ai/care-contract";
import { generateCareContract } from "@/server/ai/care-contract";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";
import { careInput } from "./fixtures/b3";

describe("B3 capability registry and deterministic plan validation", () => {
  it("exposes the documented P0 capabilities and their limits", () => {
    expect(Object.keys(CAPABILITY_REGISTRY)).toEqual(expect.arrayContaining([
      "LOCATION_CHECK", "PHOTO_CAPTURE", "NUMERIC_INPUT", "CHOICE_QUESTION", "NUMBER_QUESTION",
      "TEXT_NOTE", "CHECKLIST_CONFIRM", "DURATION", "DEPART_MARK",
    ]));
    expect(getEnabledCapabilities().some((item) => item.id === "PHOTO_CAPTURE")).toBe(true);
    expect(CAPABILITY_REGISTRY.LOCATION_CHECK.cannotConclude).toContain("已进入住宅");
  });

  it("uses a non-photo objective check when photo capture is disabled", () => {
    const input = careInput();
    const draft = buildCareContractTemplate(input, { capabilities: { PHOTO_CAPTURE: false } });
    expect(draft.tasks.flatMap((task) => task.checks ?? []).some((item) => item.capability === "PHOTO_CAPTURE")).toBe(false);
    expect(draft.tasks.flatMap((task) => task.evidenceRequirements ?? []).some((item) => /IMAGE/.test(item))).toBe(false);
    const validation = validateCareContractCapabilities(draft, input, { capabilities: { PHOTO_CAPTURE: false } });
    expect(validation.ok).toBe(true);
    if (validation.ok) expect(validation.draft.tasks.every((task) => (task.checks ?? []).some((item) => item.objective))).toBe(true);
  });

  it("rejects disabled capabilities, private check text and unbounded burden", () => {
    const input = careInput();
    const draft = structuredClone(buildCareContractTemplate(input));
    draft.tasks[0].checks = Array.from({ length: 9 }, (_, index) => ({
      id: `extra-${index}`, capability: "PHOTO_CAPTURE" as const,
      params: { role: "SINGLE" as const, subject: "猫碗" }, objective: true, explanation: "能说明已提交照片",
    }));
    const validation = validateCareContractCapabilities(draft, input, { capabilities: { PHOTO_CAPTURE: false } });
    expect(validation.ok).toBe(false);
    if (!validation.ok) expect(validation.errors).toContain("CAPABILITY_DISABLED:PHOTO_CAPTURE");

    draft.tasks[0].checks = Array.from({ length: 9 }, (_, index) => ({
      id: `photo-${index}`, capability: "PHOTO_CAPTURE" as const,
      params: { role: "SINGLE" as const, subject: "猫碗" }, objective: true, explanation: "能说明已提交照片",
    }));
    const overLimit = validateCareContractCapabilities(draft, input);
    expect(overLimit.ok).toBe(false);
    if (!overLimit.ok) expect(overLimit.errors).toContain("CAPABILITY_PHOTO_LIMIT");
  });

  it("includes the enabled registry and burden limits in the model prompt", async () => {
    const input = careInput();
    let captured: LlmRequest | undefined;
    const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "capability-test", supportsImages: false };
    const adapter: LlmAdapter = {
      ...metadata,
      async complete(request) {
        captured = request;
        const user = request.messages.find((message) => message.role === "user");
        const payload = JSON.parse(String(user?.content ?? "{}")) as { instructions?: Array<{ id: string }>; questions?: Array<{ id: string }> };
        return { ...metadata, content: JSON.stringify({ instructionIds: (payload.instructions ?? []).map((item) => item.id), questionIds: (payload.questions ?? []).map((item) => item.id) }), toolCalls: [], finishReason: "stop" };
      },
      async *stream() { throw new Error("UNUSED"); },
    };
    await generateCareContract(input, adapter);
    const prompt = JSON.stringify(captured?.messages ?? []);
    expect(prompt).toContain("PHOTO_CAPTURE");
    expect(prompt).toContain("cannotConclude");
    expect(prompt).toContain("burdenLimits");
  });

  it("turns an owner request to take fewer photos into a bounded replan", () => {
    const draft = buildCareContractTemplate(careInput(), { ownerEdits: "主人意见：少拍几张照片，但仍要能客观核验。" });
    expect(draft.tasks.flatMap((task) => task.checks ?? []).filter((item) => item.capability === "PHOTO_CAPTURE")).toHaveLength(5);
    expect(validateCareContractCapabilities(draft, careInput(), { ownerEdits: "少拍几张" }).ok).toBe(true);
  });
});
