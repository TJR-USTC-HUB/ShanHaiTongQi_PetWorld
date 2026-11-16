import { describe, expect, it } from "vitest";
import { assessRequestSafety, assessWithRules, dangerTaboos, safetyText } from "@/server/ai/request-safety";
import { healthText, planHealthRequest, planWithRules } from "@/server/ai/health-plan";
import { extractWithRules } from "@/server/ai/conversation-extractor";
import type { LlmAdapter } from "@/server/ai/llm";

const fake = { mode: "fake", fallbackReason: "TEST_FAKE", complete: async () => { throw new Error("no model"); } } as unknown as LlmAdapter;
const realReturning = (payload: unknown): LlmAdapter => ({ mode: "real", complete: async () => ({ mode: "real", content: JSON.stringify(payload), toolCalls: [], finishReason: "stop" }) } as unknown as LlmAdapter);

describe("喂养请求的安全与歧义检查（规则兜底）", () => {
  it("给狗喂巧克力：说危害和原因，用“不建议”，不说系统不支持，并写进禁忌", () => {
    const result = assessWithRules({ message: "我要喂我的狗巧克力，明天中午12点" });
    expect(result.notices[0]).toMatchObject({ level: "danger", item: "巧克力" });
    expect(safetyText(result)).toContain("不建议"); expect(safetyText(result)).toContain("可可碱"); expect(safetyText(result)).not.toMatch(/不支持|无法/);
    expect(dangerTaboos(result)).toEqual(["不建议喂巧克力（平台提醒）"]);
  });
  it("“不要喂巧克力”是禁忌，不是要喂，不提醒", () => {
    expect(assessWithRules({ message: "我的狗不能吃巧克力，明天中午12点喂食" }).notices).toEqual([]);
    expect(assessWithRules({ message: "不要给我的狗喂巧克力" }).notices).toEqual([]);
  });
  it("老鼠药：说明不是治病的药、会致命，并追问是不是兽医开的药及药名", () => {
    const result = assessWithRules({ message: "我要喂我的老鼠老鼠药，明天中午12点" });
    expect(result.notices[0].text).toContain("不是给老鼠治病的药"); expect(result.notices[0].text).toContain("致命");
    expect(result.clarification?.question).toContain("药品名称"); expect(result.clarification?.options).toHaveLength(2);
  });
  it("小浣熊出现两次：先问是名字还是干脆面；说清楚了就不再问", () => {
    expect(assessWithRules({ message: "我要喂我的小浣熊小浣熊" }).clarification?.question).toContain("干脆面");
    expect(assessWithRules({ message: "我的宠物浣熊名字叫小浣熊，不是干脆面" }).clarification).toBeUndefined();
    const snack = assessWithRules({ message: "我要喂的是小浣熊干脆面，喂我的小浣熊" });
    expect(snack.clarification).toBeUndefined(); expect(snack.notices[0]).toMatchObject({ level: "caution", item: "干脆面" });
  });
  it("没有提到喂食的话不会误报", () => {
    expect(assessWithRules({ message: "我家狗叫巧克力，明天上午9点上门遛狗" }).notices).toEqual([]);
  });
});

describe("模型为主、规则兜底", () => {
  it("没有可用模型：用规则层的提醒和追问", async () => {
    const result = await assessRequestSafety({ message: "我要喂我的老鼠老鼠药", adapter: fake });
    expect(result.mode).toBe("rules"); expect(result.clarification).toBeDefined();
  });
  it("模型能判断规则列表之外的东西（泛化）；规则层不替模型追问", async () => {
    const result = await assessRequestSafety({ message: "我要喂我的小浣熊小浣熊", adapter: realReturning({ hazards: [{ item: "干脆面", level: "caution", reason: "盐和油太重，伤肠胃" }], ambiguity: null }) });
    expect(result.mode).toBe("real"); expect(result.notices[0].text).toContain("不建议喂干脆面"); expect(result.clarification).toBeUndefined();
    const exotic = await assessRequestSafety({ message: "我要喂我的刺猬葡萄", adapter: realReturning({ hazards: [{ item: "葡萄", level: "caution", reason: "糖分高，容易引起腹泻" }], ambiguity: null }) });
    expect(exotic.notices.map((item) => item.item)).toEqual(["葡萄"]);
  });
  it("模型漏掉的危险级提醒由规则补上；模型给出剂量/诊断的内容被丢弃", async () => {
    const miss = await assessRequestSafety({ message: "我要喂我的狗巧克力", adapter: realReturning({ hazards: [], ambiguity: null }) });
    expect(miss.notices[0].item).toBe("巧克力");
    const dosage = await assessRequestSafety({ message: "我要喂我的狗药", adapter: realReturning({ hazards: [{ item: "药", level: "caution", reason: "每天2片，每片50mg" }], ambiguity: null }) });
    expect(dosage.notices).toEqual([]);
  });
  it("主人已经说清名字（叫X的Y）时，模型的追问被丢弃", async () => {
    const result = await assessRequestSafety({ message: "我有一个叫鹦鹉的斗鱼，明天9点喂一下", adapter: realReturning({ hazards: [], ambiguity: { question: "鹦鹉是名字吗？", options: [{ label: "是名字", value: "是名字" }, { label: "想喂鹦鹉", value: "想喂鹦鹉" }] } }) });
    expect(result.clarification).toBeUndefined();
  });
});

describe("物种识别：叫鹦鹉的斗鱼", () => {
  it("名字是鹦鹉，种类是斗鱼", () => {
    const { pets } = extractWithRules({ message: "我有一个叫鹦鹉的斗鱼，明天上午9点帮我喂一下，预算50元", context: { referenceTime: "2026-11-16T04:00:00Z", pets: [], known: {}, sourceSpans: [] } });
    expect(pets[0].fields).toMatchObject({ name: "鹦鹉", species: "斗鱼" });
  });
});

describe("宠物不舒服：观察规划（不诊断、不给药物剂量）", () => {
  it("规则兜底：症状给观察计划和就医信号；紧急情况只说立即就医", () => {
    const plan = planWithRules({ message: "我家猫一直呕吐", species: "猫" })!;
    expect(plan.urgency).toBe("vet_soon"); expect(plan.observation.length).toBeGreaterThan(1); expect(healthText(plan)).toContain("不做诊断");
    const emergency = planWithRules({ message: "我的鸟一直抽搐站不起来", species: "鸟" })!;
    expect(emergency.urgency).toBe("emergency"); expect(healthText(emergency)).not.toContain("安排宠托师");
    expect(planWithRules({ message: "明天上午9点喂猫" })).toBeUndefined();
  });
  it("喂药没说药名/医嘱：追问药品名称，并声明不推荐药物和剂量", () => {
    const plan = planWithRules({ message: "帮我喂药", species: "猫" })!;
    expect(plan.medication).toEqual({ mentioned: true, needsName: true }); expect(healthText(plan)).toContain("不推荐药物和剂量");
    expect(planWithRules({ message: "我的猫在吃兽医开的药，明晚帮我喂药" })!.medication?.needsName).toBe(false);
  });
  it("模型按症状和物种泛化出观察要点；紧急不能被降级；含诊断/剂量/保证的输出丢弃回规则计划", async () => {
    const good = await planHealthRequest({ message: "我的斗鱼浮头还有白点", species: "斗鱼", adapter: realReturning({ urgency: "vet_soon", headline: "建议尽快让兽医看看，宠托师可上门观察记录。", observation: ["记录浮头频率", "拍照记录白点位置"], redFlags: ["呼吸困难或侧翻沉底"] }) });
    expect(good?.mode).toBe("real"); expect(good?.observation).toEqual(["记录浮头频率", "拍照记录白点位置"]);
    const downgraded = await planHealthRequest({ message: "我的鸟一直抽搐", species: "鸟", adapter: realReturning({ urgency: "routine", headline: "不严重", observation: ["看看"], redFlags: ["无"] }) });
    expect(downgraded?.urgency).toBe("emergency"); expect(downgraded?.mode).toBe("rules");
    const bad = await planHealthRequest({ message: "我家狗拉肚子", species: "狗", adapter: realReturning({ urgency: "vet_soon", headline: "可能是肠炎，建议吃药", observation: ["每天2片"], redFlags: ["无"] }) });
    expect(bad?.mode).toBe("rules"); expect(JSON.stringify(bad)).not.toMatch(/肠炎|2片/);
  });
});
