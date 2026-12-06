import { describe, expect, it, vi } from "vitest";
import { assertOwner, requireCurrentUser } from "@/lib/auth/guard";
import { createLlmAdapter, LlmError } from "@/server/ai/llm";
import { prisma } from "@/server/db";
import { POST } from "../src/app/api/pets/[id]/care-qa/route";
import { detectEmergencySymptom, lookupLocalSafetyHints, NON_DIAGNOSTIC_DISCLAIMER, redactCareQaText } from "../src/server/ai/pet-context";

vi.mock("@/lib/auth/guard", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/guard")>(),
  assertOwner: vi.fn(), requireCurrentUser: vi.fn(),
}));
vi.mock("@/server/db", () => ({ prisma: { careEntry: { findMany: vi.fn() } } }));
vi.mock("@/server/ai/llm", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/ai/llm")>(),
  createLlmAdapter: vi.fn(),
}));

describe("小栖问答本地安全规则", () => {
  it.each([
    ["我家猫误食了百合花瓣", "误食百合"],
    ["我家狗突然抽搐", "抽搐"],
    ["猫出现尿闭", "尿闭"],
    ["猫持续呕吐超过２４小时", "持续呕吐超24小时"],
  ])("识别紧急症状：%s", (question, keyword) => {
    expect(detectEmergencySymptom(question)).toEqual({ isEmergency: true, matchedKeywords: [keyword] });
  });

  it("普通喂养问题走日常问答", () => {
    expect(detectEmergencySymptom("成年猫一天喂几顿？")).toEqual({ isEmergency: false, matchedKeywords: [] });
  });

  it("从内置规则检索食物禁忌", () => {
    expect(lookupLocalSafetyHints("巧克力和葡萄有什么禁忌？")).toEqual([
      expect.stringContaining("巧克力"), expect.stringContaining("葡萄"),
    ]);
  });

  it("提供固定的非诊疗免责声明", () => {
    expect(NON_DIAGNOSTIC_DISCLAIMER).toBe("以上仅为基于宠物档案与日常照护知识的参考建议，不构成执业兽医诊断或处方；如宠物出现持续异常或急性症状，请立即前往正规宠物医院就诊。");
  });

  it.each(["联系电话 13800138000", "朝阳路 12 号", "门禁码 4821"])("移除自由文本里的敏感信息：%s", (text) => {
    expect(redactCareQaText(text)).toBe("[REDACTED]");
  });
});

function ask(question: string) {
  vi.clearAllMocks();
  vi.mocked(requireCurrentUser).mockResolvedValue({ id: "owner-1" } as Awaited<ReturnType<typeof requireCurrentUser>>);
  vi.mocked(assertOwner).mockResolvedValue({
    id: "pet-1", profileVersion: 3, name: "团团", species: "猫", profile: { address: "朝阳路12号" },
    ownerId: "owner-1", slug: "pet-1", birthApprox: null, avatarMediaId: null, publicPrefs: {},
    createdAt: new Date(), updatedAt: new Date(),
  });
  vi.mocked(prisma.careEntry.findMany).mockResolvedValue([]);
  return POST(new Request("http://localhost/api/pets/pet-1/care-qa", {
    method: "POST", body: JSON.stringify({ question }),
  }), { params: Promise.resolve({ id: "pet-1" }) });
}

describe("小栖问答 API", () => {
  it("紧急问题在鉴权后返回固定就医指引", async () => {
    const response = await ask("我家猫误食了百合");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: {
      riskLevel: "EMERGENCY", profileVersion: 3, answer: expect.stringContaining(NON_DIAGNOSTIC_DISCLAIMER),
    } });
    expect(assertOwner).toHaveBeenCalledWith("pet-1", "owner-1");
    expect(prisma.careEntry.findMany).not.toHaveBeenCalled();
    expect(createLlmAdapter).not.toHaveBeenCalled();
  });

  it("上游失败时返回 503 和本地依据", async () => {
    const complete = vi.fn().mockRejectedValue(new LlmError("LLM_NETWORK_ERROR"));
    vi.mocked(createLlmAdapter).mockReturnValue({ complete } as unknown as ReturnType<typeof createLlmAdapter>);
    const response = await ask("巧克力需要放在哪里？");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false, error: { code: "AI_UPSTREAM_UNAVAILABLE" },
      details: { fallbackHints: [expect.stringContaining("巧克力")], disclaimer: NON_DIAGNOSTIC_DISCLAIMER },
    });
    expect(prisma.careEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ petId: "pet-1", pet: { ownerId: "owner-1" }, reviewStatus: "CONFIRMED" }), take: 20,
    }));
    expect(JSON.stringify(complete.mock.calls)).not.toContain("朝阳路12号");
  });
});
