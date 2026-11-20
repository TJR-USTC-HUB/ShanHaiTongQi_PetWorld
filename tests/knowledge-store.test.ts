import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import type { LlmAdapter } from "@/server/ai/llm";
import { SEED_CARDS } from "@/server/ai/knowledge";
import { createVetCard, handleKnowledgeSignal, listKnowledgeCards, loadActiveCardsFromDb, recordAnswerSample, recordKnowledgeFeedback, recordKnowledgeSignal, reviewAnswer, reviewKnowledgeCard, syncSeedCards } from "@/server/knowledge/store";

const fake = { mode: "fake", fallbackReason: "TEST_FAKE", complete: async () => { throw new Error("no model"); } } as unknown as LlmAdapter;
const suffix = `kb-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let reviewer = { id: "", displayName: "测试兽医" };

describe("知识库数据层与兽医审核", () => {
  beforeAll(async () => {
    await prisma.knowledgeReview.deleteMany({});
    await prisma.knowledgeCard.deleteMany({});
    await prisma.knowledgeSignal.deleteMany({});
    await prisma.answerReview.deleteMany({});
    const admin = await prisma.adminAccount.create({ data: { username: suffix, passwordHash: "x", displayName: "测试兽医", role: "REVIEWER" } });
    reviewer = { id: admin.id, displayName: admin.displayName };
  });

  it("种子卡片写入数据库，重复同步不覆盖", async () => {
    expect((await syncSeedCards()).created).toBe(SEED_CARDS.length);
    expect((await syncSeedCards()).created).toBe(0);
    expect((await listKnowledgeCards({ q: "巧克力" })).map((row) => row.card.id)).toContain("A-chocolate");
  });

  it("审核：没有出处不能照原样通过；改写补出处后通过，版本 +1，留审核记录和后台日志；同一幂等键不重复", async () => {
    await expect(reviewKnowledgeCard({ cardId: "A-tobacco", reviewer, decision: "APPROVE", idempotencyKey: `${suffix}-a1` })).rejects.toThrow("出处");
    const revised = await reviewKnowledgeCard({ cardId: "A-tobacco", reviewer, decision: "REVISE", card: { reason: "含尼古丁，猫狗误食少量也可能中毒", sources: [{ tier: "VET", title: "执业兽医审核意见", accessed: "2026-11-19" }] }, note: "补充出处", idempotencyKey: `${suffix}-a2` });
    expect(revised).toMatchObject({ status: "reviewed", version: 2, reviewer: "测试兽医", reason: "含尼古丁，猫狗误食少量也可能中毒" });
    const again = await reviewKnowledgeCard({ cardId: "A-tobacco", reviewer, decision: "REVISE", card: { reason: "别的内容" }, idempotencyKey: `${suffix}-a2` });
    expect(again.version).toBe(2);
    expect(await prisma.knowledgeReview.count({ where: { cardId: "A-tobacco" } })).toBe(1);
    expect(await prisma.adminActionLog.count({ where: { adminId: reviewer.id, action: "KNOWLEDGE_REVISE" } })).toBe(1);
    await expect(reviewKnowledgeCard({ cardId: "A-chocolate", reviewer, decision: "REVISE", card: { reason: "每天2片即可缓解" }, idempotencyKey: `${suffix}-a3` })).rejects.toThrow("剂量");
  });

  it("下线种子卡片、兽医新写卡片都进入运行时卡片；信号起草的草稿不生效", async () => {
    await reviewKnowledgeCard({ cardId: "A-milk", reviewer, decision: "RETIRE", idempotencyKey: `${suffix}-r1` });
    await createVetCard({ reviewer, card: { id: "A-vet-areca", library: "A", species: ["any"], entities: ["槟榔"], item: "槟榔", level: "danger", reason: "含槟榔碱，宠物吃了可能中毒", sources: [{ tier: "VET", title: "执业兽医审核意见", accessed: "2026-11-19" }] }, idempotencyKey: `${suffix}-c1` });
    await expect(createVetCard({ reviewer, card: { id: "A-vet-bad", library: "A", species: ["any"], entities: ["某药"], item: "某药", level: "caution", reason: "建议吃药，每天2片", sources: [{ tier: "VET", title: "意见", accessed: "2026-11-19" }] }, idempotencyKey: `${suffix}-c2` })).rejects.toThrow();
    const signal = await recordKnowledgeSignal({ type: "UNCOVERED_HAZARD", text: "模型提醒“酒心糖”", detail: { item: "酒心糖", level: "danger", reason: "含酒精", kind: "dog" }, dedupeKey: `${suffix}-s1` });
    await handleKnowledgeSignal({ signalId: signal.id, reviewer, action: "DRAFT", adapter: fake });
    const active = await loadActiveCardsFromDb();
    expect(active.find((card) => card.id === "A-milk")?.status).toBe("retired");
    expect(active.some((card) => card.id === "A-vet-areca" && card.status === "reviewed")).toBe(true);
    expect(active.some((card) => card.id.startsWith("A-signal-"))).toBe(false);
  });

  it("信号：同一个去重键累加次数；起草后不能再处理；可以忽略", async () => {
    const first = await recordKnowledgeSignal({ type: "OWNER_REJECT", text: "「喂水」主人未通过：没看到水 13812345678", detail: { taskTitle: "喂水", note: "没看到水" }, dedupeKey: `${suffix}-s2` });
    const second = await recordKnowledgeSignal({ type: "OWNER_REJECT", text: "「喂水」主人未通过：没看到水", detail: {}, dedupeKey: `${suffix}-s2` });
    expect(second.id).toBe(first.id); expect(second.hits).toBe(2);
    expect(first.text).not.toContain("13812345678");
    const drafted = await handleKnowledgeSignal({ signalId: first.id, reviewer, action: "DRAFT", adapter: fake });
    expect("card" in drafted ? drafted.card : undefined).toMatchObject({ library: "D", status: "draft", item: "喂水" });
    await expect(handleKnowledgeSignal({ signalId: first.id, reviewer, action: "DISMISS" })).rejects.toThrow("处理过");
    const other = await recordKnowledgeSignal({ type: "EVAL_FAILURE", text: "评测失败", dedupeKey: `${suffix}-s3` });
    expect((await handleKnowledgeSignal({ signalId: other.id, reviewer, action: "DISMISS" })).signal.status).toBe("DISMISSED");
  });

  it("回答审核：改写不能含剂量；通过/改写只能做一次", async () => {
    const answer = await recordAnswerSample({ feature: "request_safety", message: "给狗吃巧克力", species: ["狗"], output: "⚠️ 不建议给狗喂巧克力：含可可碱。", cardIds: ["A-chocolate"] });
    await expect(reviewAnswer({ answerId: answer!.id, reviewer, decision: "CORRECT", correctedText: "可以吃药，每天2片" })).rejects.toThrow("剂量");
    const corrected = await reviewAnswer({ answerId: answer!.id, reviewer, decision: "CORRECT", correctedText: "不建议给狗喂巧克力：含可可碱，吃了会中毒；误食请尽快联系兽医。" });
    expect(corrected.status).toBe("CORRECTED");
    await expect(reviewAnswer({ answerId: answer!.id, reviewer, decision: "APPROVE" })).rejects.toThrow("已经审核过");
  });

  it("对话闭环：真实模型的知识缺口、漏报记成信号，回答进入审核", async () => {
    const before = await prisma.answerReview.count();
    await recordKnowledgeFeedback({ message: "给狗吃巧克力和酒心糖", species: ["狗"], safety: { mode: "real", cardIds: ["A-chocolate"], notices: [{ level: "danger", item: "巧克力", cardId: "A-chocolate", text: "不建议喂巧克力：含可可碱。" }, { level: "danger", item: "酒心糖", text: "不建议喂酒心糖：含酒精。" }], uncovered: [{ item: "酒心糖", level: "danger", reason: "含酒精" }], missedByModel: ["A-chocolate"] } });
    expect(await prisma.knowledgeSignal.findFirst({ where: { type: "UNCOVERED_HAZARD", dedupeKey: "uncovered:dog:酒心糖" } })).toMatchObject({ status: "NEW" });
    expect(await prisma.knowledgeSignal.count({ where: { type: "MODEL_MISSED_DANGER", cardId: "A-chocolate" } })).toBe(1);
    expect(await prisma.answerReview.count()).toBe(before + 1);
    // 症状知识缺口：真实模型给了观察规划但没有对应的症状卡片 → 记信号，起草为 C 库草稿
    await recordKnowledgeFeedback({ message: "我家狗一直发抖", species: ["狗"], health: { urgency: "routine", headline: "宠托师可以上门观察记录。", observation: ["记录发抖的频率和时间"], redFlags: ["呼吸困难或吐不出东西"], mode: "real", cardIds: [] } });
    const gap = await prisma.knowledgeSignal.findFirst({ where: { type: "UNCOVERED_SYMPTOM" } });
    expect(gap?.dedupeKey).toBe("uncovered-symptom:dog:发抖");
    const drafted = await handleKnowledgeSignal({ signalId: gap!.id, reviewer, action: "DRAFT", adapter: fake });
    expect("card" in drafted ? drafted.card : undefined).toMatchObject({ library: "C", status: "draft", entities: ["发抖"] });
    // 没有真实模型的结果不记录
    await recordKnowledgeFeedback({ message: "给狗吃葡萄", species: ["狗"], safety: { mode: "rules", cardIds: [], notices: [{ level: "danger", item: "葡萄", text: "不建议" }] } });
    expect(await prisma.answerReview.count()).toBe(before + 2);
  });
});
