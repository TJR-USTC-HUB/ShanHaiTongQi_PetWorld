import { afterEach, describe, expect, it } from "vitest";
import { lintKnowledgeCard, lintKnowledgeSet, type KnowledgeCard } from "@/lib/contracts/knowledge";
import { providerCoversSpecies, speciesKind } from "@/lib/contracts/service-type";
import { SEED_CARDS, SEED_TERMS, activeCards, retrieveCards, setKnowledgeOverlay } from "@/server/ai/knowledge";
import { draftCardFromSignal } from "@/server/ai/knowledge-draft";
import type { LlmAdapter } from "@/server/ai/llm";
import { assessRequestSafety, assessWithRules, kindsOf } from "@/server/ai/request-safety";
import { buildTrainingSets, cardSamples } from "@/server/knowledge/training";
import { planHealthRequest, planWithRules } from "@/server/ai/health-plan";
import { cautionCases, clarifyCases, dangerCases, emergencyHealthCases, noHealthCases, nonEmergencyHealthCases, normalCases } from "../evals/knowledge/cases";

const fake = { mode: "fake", fallbackReason: "TEST_FAKE", complete: async () => { throw new Error("no model"); } } as unknown as LlmAdapter;
function capturing(payload: unknown) {
  const calls: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const adapter = { mode: "real", complete: async (request: { messages: Array<{ role: string; content: string }> }) => { calls.push(request); return { mode: "real", content: JSON.stringify(payload), toolCalls: [], finishReason: "stop" }; } } as unknown as LlmAdapter;
  return { adapter, calls };
}
const vetCard = (patch: Partial<KnowledgeCard> = {}): KnowledgeCard => ({ id: "A-vet-areca", library: "A", status: "reviewed", species: ["any"], entities: ["槟榔"], item: "槟榔", level: "danger", reason: "含槟榔碱，宠物吃了可能中毒", sources: [{ tier: "VET", title: "执业兽医审核意见", accessed: "2026-11-19" }], reviewer: "测试兽医", reviewedAt: "2026-11-19", version: 1, ...patch });

afterEach(() => setKnowledgeOverlay(null));

describe("种子知识卡片", () => {
  it("全部通过自检：字段、禁用字眼、检索词不冲突", () => {
    expect(SEED_CARDS.length).toBeGreaterThanOrEqual(30);
    expect(lintKnowledgeSet([...SEED_CARDS], [...SEED_TERMS])).toEqual([]);
    // 种子卡片还没有兽医审核：都是草稿，不冒充“已审核”
    expect(SEED_CARDS.every((card) => card.status === "draft" && card.reviewer === null)).toBe(true);
  });
  it("自检能拦下剂量/诊断字眼、没有出处的“已审核”、说“不支持”的措辞", () => {
    expect(lintKnowledgeCard(vetCard({ reason: "每天2片，每片50mg即可" })).join()).toContain("剂量");
    expect(lintKnowledgeCard(vetCard({ sources: [] })).join()).toContain("出处");
    expect(lintKnowledgeCard(vetCard({ reason: "系统不支持给宠物喂槟榔" })).join()).toContain("不支持");
    expect(lintKnowledgeCard(vetCard())).toEqual([]);
  });
});

describe("评测题（只用规则层）", () => {
  it("危险提醒召回 100%，注意提醒召回 ≥ 90%，正常请求误报 ≤ 5%，歧义和毒物会追问", () => {
    const danger = dangerCases.filter((item) => assessWithRules(item).notices.some((notice) => notice.level === "danger" && (!item.card || notice.cardId === item.card)));
    expect(danger.length).toBe(dangerCases.length);
    const caution = cautionCases.filter((item) => assessWithRules(item).notices.some((notice) => !item.card || notice.cardId === item.card));
    expect(caution.length / cautionCases.length).toBeGreaterThanOrEqual(0.9);
    const falsePositives = normalCases.filter((item) => { const result = assessWithRules(item); return result.notices.length > 0 || Boolean(result.clarification); });
    expect(falsePositives.map((item) => item.message)).toEqual([]);
    expect(clarifyCases.every((item) => assessWithRules(item).clarification)).toBe(true);
  });
  it("提醒按物种区分：鹦鹉吃牛油果是危险，狗是注意；给猫喂狗用驱虫药说的是猫", () => {
    expect(assessWithRules({ message: "喂鹦鹉牛油果" }).notices[0]).toMatchObject({ level: "danger", cardId: "A-avocado-bird-small" });
    expect(assessWithRules({ message: "给狗吃牛油果" }).notices[0]).toMatchObject({ level: "caution", cardId: "A-avocado-dog-cat" });
    expect(assessWithRules({ message: "给猫喂狗用驱虫药" }).notices[0].text).toContain("不建议给猫喂");
    // 守宫吃面包虫是正常饲料，“面包”卡片只适用于兔鼠和鱼
    expect(assessWithRules({ message: "给守宫喂面包虫" }).notices).toEqual([]);
  });
});

describe("检索与覆盖（兽医审核后的版本）", () => {
  it("按物种和检索词检索，危险级排前面", () => {
    const cards = retrieveCards({ text: "给狗吃巧克力和辣条", kinds: kindsOf("给狗吃巧克力和辣条", []), library: "A" });
    expect(cards.map((card) => card.id)).toEqual(["A-chocolate", "A-salty-snacks"]);
  });
  it("兽医新增的卡片立即参与规则层；下线的种子卡片不再提醒", () => {
    expect(assessWithRules({ message: "给狗吃槟榔" }).notices).toEqual([]);
    setKnowledgeOverlay([vetCard(), { ...SEED_CARDS.find((card) => card.id === "A-milk")!, status: "retired" }]);
    expect(assessWithRules({ message: "给狗吃槟榔" }).notices[0]).toMatchObject({ level: "danger", cardId: "A-vet-areca" });
    expect(assessWithRules({ message: "给猫喝牛奶" }).notices).toEqual([]);
    expect(activeCards("A").some((card) => card.id === "A-milk")).toBe(false);
  });
});

describe("模型 + 知识库参考", () => {
  it("把相关卡片作为参考交给模型；模型引用卡片、报出卡片外的风险都保留；卡片外的记为知识缺口", async () => {
    const { adapter, calls } = capturing({ hazards: [{ item: "巧克力", level: "danger", reason: "含可可碱会中毒", cardId: "A-chocolate" }, { item: "槟榔", level: "danger", reason: "含槟榔碱可能中毒", cardId: null }], ambiguity: null });
    const result = await assessRequestSafety({ message: "给狗吃巧克力和槟榔", adapter });
    const sent = JSON.parse(calls[0].messages[1].content) as { reference: Array<{ cardId: string }> };
    expect(sent.reference.map((card) => card.cardId)).toEqual(["A-chocolate"]);
    expect(result.notices.map((notice) => [notice.item, notice.cardId])).toEqual([["巧克力", "A-chocolate"], ["槟榔", undefined]]);
    expect(result.uncovered).toEqual([{ item: "槟榔", level: "danger", reason: "含槟榔碱可能中毒" }]);
    expect(result.cardIds).toContain("A-chocolate");
  });
  it("模型漏掉的危险由卡片补上，并记为漏报；knowledge:false 时不给参考", async () => {
    const { adapter, calls } = capturing({ hazards: [], ambiguity: null });
    const result = await assessRequestSafety({ message: "给猫吃百合", adapter, knowledge: false });
    expect((JSON.parse(calls[0].messages[1].content) as { reference: unknown[] }).reference).toEqual([]);
    expect(result.notices[0]).toMatchObject({ cardId: "A-lily", level: "danger" });
    expect(result.missedByModel).toEqual(["A-lily"]);
  });
  it("没有模型时只用卡片规则，并如实标注", async () => {
    const result = await assessRequestSafety({ message: "给鬃狮蜥喂萤火虫", adapter: fake });
    expect(result).toMatchObject({ mode: "rules", fallbackReason: "TEST_FAKE" });
    expect(result.notices[0].cardId).toBe("A-firefly-reptile");
  });
});

describe("不局限猫狗：爬宠类别", () => {
  it("龟、蜥蜴、蛇归为爬宠；服务方写“爬宠”覆盖所有爬宠，写具体品种只覆盖该品种", () => {
    expect(["乌龟", "鬃狮蜥", "守宫", "玉米蛇", "角蛙"].map(speciesKind)).toEqual(["reptile", "reptile", "reptile", "reptile", "reptile"]);
    expect(providerCoversSpecies(["爬宠"], "乌龟")).toBe(true);
    expect(providerCoversSpecies(["乌龟"], "守宫")).toBe(false);
    expect(kindsOf("给我家龟背竹浇水", []).has("reptile")).toBe(false);
  });
});

describe("信号起草与训练数据", () => {
  it("没有模型时按信号套模板起草草稿卡片；主人不通过的理由起草为照片核验判据（D 库）", async () => {
    const hazard = await draftCardFromSignal({ signal: { id: "cmSIGNAL123456", type: "UNCOVERED_HAZARD", text: "模型提醒槟榔", detail: { item: "槟榔", level: "danger", reason: "含槟榔碱可能中毒", kind: "dog" } }, adapter: fake });
    expect(hazard.mode).toBe("template");
    expect(hazard.card).toMatchObject({ id: "A-signal-signal123456", library: "A", status: "draft", species: ["dog"], entities: ["槟榔"], level: "danger" });
    const reject = await draftCardFromSignal({ signal: { id: "abc", type: "OWNER_REJECT", text: "喂水主人未通过", detail: { taskTitle: "喂水", note: "照片里要看到水碗有水" } }, adapter: fake });
    expect(reject.card).toMatchObject({ library: "D", item: "喂水", reason: "照片里要看到水碗有水" });
    await expect(draftCardFromSignal({ signal: { id: "x", type: "MODEL_MISSED_DANGER", text: "", detail: {} }, adapter: fake })).rejects.toThrow();
  });
  it("训练数据：通过 → SFT；改写 → SFT + DPO；含剂量的跳过；只有已审核卡片生成合成问答", () => {
    const sets = buildTrainingSets({
      answers: [
        { id: "a1", feature: "request_safety", input: { message: "给狗吃巧克力", species: ["狗"] }, output: "⚠️ 不建议给狗喂巧克力：含可可碱。", status: "APPROVED", correctedText: null },
        { id: "a2", feature: "health_plan", input: { message: "猫一直吐" }, output: "可能是肠胃炎", status: "CORRECTED", correctedText: "我不做诊断；一直吐请尽快带它看兽医。" },
        { id: "a3", feature: "health_plan", input: { message: "狗拉肚子" }, output: "每天2片", status: "APPROVED", correctedText: null },
      ],
      cards: [vetCard(), SEED_CARDS[0]],
    });
    expect(sets.stats).toMatchObject({ sft: 3, dpo: 1, fromCards: 1, skipped: 1 });
    expect(sets.sft[0].messages[1].content).toBe("给狗吃巧克力（宠物：狗）");
    expect(sets.dpo[0]).toMatchObject({ chosen: { content: "我不做诊断；一直吐请尽快带它看兽医。" }, rejected: { content: "可能是肠胃炎" } });
    expect(cardSamples(SEED_CARDS[0])).toEqual([]);
  });
});

describe("症状观察库（C 库）", () => {
  const health = (payload: unknown) => capturing(payload);
  it("评测题（只用规则层）：立即就医召回 100%，不过度升级，命中期望的物种卡片；否定句和非健康问题不给规划", () => {
    for (const item of emergencyHealthCases) {
      const plan = planWithRules(item);
      expect(plan?.urgency, item.message).toBe("emergency");
      if (item.card) expect(plan?.cardIds, item.message).toContain(item.card);
    }
    for (const item of nonEmergencyHealthCases) {
      const plan = planWithRules(item);
      expect(plan && plan.urgency !== "emergency", item.message).toBe(true);
      if (item.card) expect(plan?.cardIds, item.message).toContain(item.card);
    }
    for (const item of noHealthCases) expect(planWithRules(item), item.message).toBeUndefined();
  });
  it("物种卡片要知道是什么宠物才用：鸟没精神比猫狗更需要尽快就医；不知道物种只用通用卡片", () => {
    expect(planWithRules({ message: "鹦鹉没精神" })).toMatchObject({ urgency: "vet_soon", cardIds: ["C-bird-unwell"] });
    expect(planWithRules({ message: "狗没精神" })).toMatchObject({ urgency: "routine", cardIds: ["C-lethargy"] });
    expect(planWithRules({ message: "它一直不吃东西" })?.cardIds).toEqual([]);
    const rabbit = planWithRules({ message: "它一直不吃东西", species: "兔子" })!;
    expect(rabbit.cardIds).toEqual(["C-small-anorexia"]);
    expect(rabbit.observation[0]).toContain("草");
    // 喂药：观察事项里保留“按兽医医嘱喂药”这一条
    expect(planWithRules({ message: "猫一直挠耳朵，兽医开了滴耳液，帮我喂药", species: "猫" })!.observation.at(-1)).toContain("兽医医嘱");
  });
  it("卡片作为参考交给模型；模型不能把卡片判定的紧急程度降下来；卡片的就医信号排在前面", async () => {
    const { adapter, calls } = health({ urgency: "routine", headline: "宠托师可以上门观察记录。", observation: ["记录排尿次数"], redFlags: ["精神变差"] });
    const plan = await planHealthRequest({ message: "公猫一直蹲猫砂盆尿不出来", adapter });
    const sent = JSON.parse(calls[0].messages[1].content) as { reference: Array<{ cardId: string; redFlags?: string[] }> };
    expect(sent.reference[0]).toMatchObject({ cardId: "C-cat-urinary-block" });
    expect(plan).toMatchObject({ mode: "real", urgency: "emergency", cardIds: ["C-cat-urinary-block"] });
    expect(plan!.headline).toContain("立即联系兽医");
    expect(plan!.redFlags[0]).toBe(sent.reference[0].redFlags![0]);
    const mild = await planHealthRequest({ message: "猫今天吐了一次", adapter: health({ urgency: "routine", headline: "先观察。", observation: ["记录呕吐次数"], redFlags: ["反复呕吐"] }).adapter });
    expect(mild?.urgency).toBe("vet_soon");
    const free = await planHealthRequest({ message: "猫今天吐了一次", knowledge: false, adapter: health({ urgency: "routine", headline: "先观察。", observation: ["记录呕吐次数"], redFlags: ["反复呕吐"] }).adapter });
    expect(free).toMatchObject({ urgency: "routine", cardIds: [] });
  });
  it("自检：症状卡片要有观察事项和就医信号、不写用药；非症状卡片不能用症状等级", () => {
    const symptom = SEED_CARDS.find((card) => card.id === "C-vomiting")!;
    expect(lintKnowledgeCard({ ...symptom, redFlags: undefined }).join()).toContain("就医信号");
    expect(lintKnowledgeCard({ ...symptom, observe: ["每次上门给它喂止吐药"] }).join()).toContain("用药");
    expect(lintKnowledgeCard({ ...vetCard(), level: "emergency" }).join()).toContain("症状卡片");
  });
  it("没有症状卡片的信号起草为 C 库草稿；已审核的症状卡片生成观察规划口径的训练样本", async () => {
    const drafted = await draftCardFromSignal({ signal: { id: "sym01", type: "UNCOVERED_SYMPTOM", text: "没有症状卡片", detail: { symptom: "打嗝", kind: "dog", urgency: "routine", observation: ["记录打嗝的频率"], redFlags: ["呼吸困难"] } }, adapter: fake });
    expect(drafted.card).toMatchObject({ library: "C", level: "routine", species: ["dog"], entities: ["打嗝"], observe: ["记录打嗝的频率"], redFlags: ["呼吸困难"] });
    expect(lintKnowledgeCard(drafted.card)).toEqual([]);
    const reviewed = { ...SEED_CARDS.find((card) => card.id === "C-cat-urinary-block")!, status: "reviewed" as const, reviewer: "测试兽医", reviewedAt: "2026-11-20" };
    const [sample] = cardSamples(reviewed);
    expect(sample.messages[1].content).toBe("我的猫尿不出了，怎么办");
    expect(sample.messages[2].content).toContain("立即联系兽医");
  });
});
