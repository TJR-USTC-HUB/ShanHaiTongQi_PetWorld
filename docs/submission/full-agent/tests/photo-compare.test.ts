import { describe, expect, it } from "vitest";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";
import { buildCareContractTemplate } from "@/server/ai/care-contract";
import { compareBeforeAfterImages, photoCompareChecksFromContract } from "@/server/ai/vision";
import { careInput } from "./fixtures/b3";

function adapter(reply: (request: LlmRequest) => string, supportsImages = true): LlmAdapter & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return { mode: "real", provider: "opendev", model: "synthetic-vision", supportsImages, requests,
    async complete(request: LlmRequest) { requests.push(request); return { mode: "real", provider: "opendev", model: "synthetic-vision", supportsImages, content: reply(request), toolCalls: [], finishReason: "stop" }; },
    async *stream() { throw new Error("not used"); },
  } as unknown as LlmAdapter & { requests: LlmRequest[] };
}
const img = Buffer.from("fake-image-bytes");
const base = { checkId: "BATH-COMPARE", expectation: "CLEANER" as const, subject: "洗澡前后的同一只宠物", before: img, after: img };

describe("服务前后对比（视觉模型辅助）", () => {
  it("把前后两张图一起发给模型，解析 same_subject 与 change", async () => {
    const model = adapter(() => JSON.stringify({ same_subject: "YES", change: "AS_EXPECTED", reason: "服务后毛发更蓬松，污渍变少" }));
    const result = await compareBeforeAfterImages({ ...base, adapter: model });
    expect(result).toMatchObject({ mode: "model", sameSubject: "YES", change: "AS_EXPECTED", checkId: "BATH-COMPARE", expectation: "CLEANER" });
    const user = model.requests[0].messages.at(-1)!.content as Array<{ type: string }>;
    expect(user.filter((part) => part.type === "image_url")).toHaveLength(2);
    expect(String(model.requests[0].messages[0].content)).toContain("不评价服务质量");
  });
  it("看不出变化 / 不是同一只：如实返回，由核验规则决定要不要人工确认", async () => {
    expect(await compareBeforeAfterImages({ ...base, adapter: adapter(() => JSON.stringify({ same_subject: "YES", change: "NO_VISIBLE_CHANGE", reason: "前后差不多" })) })).toMatchObject({ change: "NO_VISIBLE_CHANGE" });
    expect(await compareBeforeAfterImages({ ...base, adapter: adapter(() => JSON.stringify({ same_subject: "NO", change: "UNCLEAR", reason: "毛色和体型不同" })) })).toMatchObject({ sameSubject: "NO" });
  });
  it("越界描述（造假、诊断）被省略；坏输出、不支持图片、未启用都返回“未核验”，不抛错", async () => {
    expect((await compareBeforeAfterImages({ ...base, adapter: adapter(() => JSON.stringify({ same_subject: "YES", change: "AS_EXPECTED", reason: "照片是伪造合成的" })) })).reason).toContain("已省略");
    expect(await compareBeforeAfterImages({ ...base, adapter: adapter(() => "{broken") })).toMatchObject({ mode: "unavailable", fallbackReason: "MODEL_OUTPUT_UNAVAILABLE" });
    expect(await compareBeforeAfterImages({ ...base, adapter: adapter(() => "{}", false) })).toMatchObject({ mode: "unavailable", fallbackReason: "IMAGE_UNSUPPORTED" });
    expect(await compareBeforeAfterImages({ ...base, env: {} })).toMatchObject({ mode: "unavailable", fallbackReason: "VISION_DISABLED" });
  });
  it("从生效协议里取出对比核验项", () => {
    const base2 = careInput({ pet: { petId: "pet-care-1", name: "豆豆", species: "狗" } });
    const draft = buildCareContractTemplate(careInput({
      pet: base2.pet,
      request: { ...base2.request, known: { ...base2.request.known, serviceType: "PET_GROOMING" }, sourceSpans: [...base2.request.sourceSpans.filter((span) => span.field !== "serviceType"), { field: "serviceType", text: "洗澡", source: "owner_message" }] },
      provider: { ...base2.provider!, serviceTypes: ["PET_GROOMING"], taskCodes: ["CHECKIN", "OBSERVE", "BATH", "CHECKOUT"] },
    }));
    expect(photoCompareChecksFromContract(draft, "BATH")).toEqual([{ checkId: "BATH-COMPARE", expectation: "CLEANER", subject: "洗澡前后的同一只宠物" }]);
    expect(photoCompareChecksFromContract(draft, "OBSERVE")).toEqual([]);
  });
});
