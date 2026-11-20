import { z } from "zod";

/**
 * 知识卡片契约（RAG 知识库，见 docs/research/2026-11-16-RAG知识库整理方案.md）。
 * 一张卡片 = 一条带出处、可审核的事实：某类宠物吃/接触某物有什么危害、为什么不建议。
 * 只写危害和原因：不写诊断、药物、剂量（AGENTS.md 禁止项），这些由 lintKnowledgeCard 拦截。
 *
 * 库：A 饮食禁忌与毒物（已接入安全检查）；B 物种照护要点；C 症状观察与就医信号；D 照片核验判据；E 平台与主人规则。
 */
export const knowledgeLibraries = ["A", "B", "C", "D", "E"] as const;
export type KnowledgeLibrary = (typeof knowledgeLibraries)[number];
/** 物种类别（与 service-type.ts 的 SpeciesKind 一致），any 表示所有宠物。 */
export const knowledgeKinds = ["any", "cat", "dog", "bird", "fish", "small", "reptile", "other"] as const;
export type KnowledgeKind = (typeof knowledgeKinds)[number];

export const knowledgeSourceSchema = z.object({
  /** VET：执业兽医撰写或审核；REFERENCE：权威公开资料（改写成事实短句，不搬运原文） */
  tier: z.enum(["VET", "REFERENCE"]),
  title: z.string().trim().min(2).max(160),
  url: z.string().trim().url().max(400).optional(),
  section: z.string().trim().max(120).optional(),
  accessed: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict();
export type KnowledgeSource = z.infer<typeof knowledgeSourceSchema>;

export const knowledgeCardSchema = z.object({
  id: z.string().regex(/^[A-E]-[a-z0-9-]{2,60}$/),
  library: z.enum(knowledgeLibraries),
  status: z.enum(["draft", "reviewed", "retired"]),
  species: z.array(z.enum(knowledgeKinds)).min(1).max(8),
  /** 检索用的词和别名：主人原话里出现其中之一就命中 */
  entities: z.array(z.string().trim().min(1).max(20)).min(1).max(24),
  /** 分组名，如“洋葱、大蒜、韭菜” */
  item: z.string().trim().min(1).max(40),
  /** A 库等：danger（中毒或致命）/ caution（不适合但不致命）；C 库：emergency（立即就医）/ vet_soon（尽快就医）/ routine（观察记录） */
  level: z.enum(["danger", "caution", "emergency", "vet_soon", "routine"]),
  /** A 库：危害和原因；C 库：为什么要关注这个症状（不说是什么病）。一句话，会直接拼进给主人的提醒 */
  reason: z.string().trim().min(4).max(48),
  /** C 库：宠托师上门要观察和记录的事项（1–4 条） */
  observe: z.array(z.string().trim().min(2).max(40)).max(4).optional(),
  /** C 库：出现就必须立即就医的信号（1–3 条） */
  redFlags: z.array(z.string().trim().min(2).max(40)).max(3).optional(),
  /** 毒物（灭鼠药、杀虫剂这类不是食物也不是药的东西）：提醒措辞不同，并追问是不是兽医开的药 */
  poison: z.boolean().optional(),
  /** 毒物卡片的开头说法，如“老鼠药是用来灭鼠的毒药，不是给老鼠治病的药” */
  lead: z.string().trim().max(48).optional(),
  sources: z.array(knowledgeSourceSchema).max(6),
  reviewer: z.string().trim().max(60).nullable(),
  reviewedAt: z.string().nullable(),
  version: z.number().int().min(1),
}).strict();
export type KnowledgeCard = z.infer<typeof knowledgeCardSchema>;
export const SYMPTOM_LEVELS = ["emergency", "vet_soon", "routine"] as const;
export type SymptomLevel = (typeof SYMPTOM_LEVELS)[number];
const URGENCY_RANK: Record<SymptomLevel, number> = { routine: 0, vet_soon: 1, emergency: 2 };
/** 两个紧急程度取更紧急的那个（只升不降）。 */
export function moreUrgent(a: SymptomLevel, b: SymptomLevel): SymptomLevel { return URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b; }

/** 一词多义：同一个词既可能是宠物名/动物，也可能是食物（小浣熊 / 小浣熊干脆面）。 */
export const ambiguityTermSchema = z.object({
  id: z.string().regex(/^amb-[a-z0-9-]{2,60}$/),
  term: z.string().trim().min(1).max(20),
  /** 原话里至少出现几次才算有歧义 */
  minCount: z.number().int().min(1).max(5),
  /** 原话已说清时（命中这个正则）不再追问 */
  resolvedBy: z.string().min(1).max(300),
  question: z.string().trim().min(4).max(90),
  options: z.array(z.object({ label: z.string().trim().min(1).max(14), value: z.string().trim().min(1).max(80) }).strict()).min(2).max(3),
}).strict();
export type AmbiguityTerm = z.infer<typeof ambiguityTermSchema>;

/** 给主人看的文字里不能出现的内容：剂量、诊断、用药建议、“不用就医”这类放心话。 */
export const forbiddenCareAdvice = /毫克|mg\b|毫升|ml\b|\d+\s*(?:片|粒|颗|滴)(?!面|叶|状)|每日\s*\d|每天\s*\d|剂量|诊断为|患有|可能是.{0,8}(?:病|炎|症)|得了|应该(?:吃|服|用).{0,4}药|建议(?:吃药|服药|用药)|可以(?:吃|喂|服).{0,6}药|无需就医|不需要(?:去)?就医|不用(?:去)?就医|没(?:有)?大碍|不严重/i;

/** 卡片自检：字段之外的规则。返回问题列表，空表示通过。 */
export function lintKnowledgeCard(card: KnowledgeCard): string[] {
  const problems: string[] = [];
  const texts = [card.item, card.reason, card.lead ?? "", ...card.entities, ...(card.observe ?? []), ...(card.redFlags ?? [])];
  if (texts.some((text) => forbiddenCareAdvice.test(text))) problems.push(`${card.id}：含剂量、诊断或用药建议类字眼`);
  if (texts.some((text) => /1[3-9]\d{9}|\d{3,4}-\d{7,8}|门禁|密码|单元|号楼/.test(text))) problems.push(`${card.id}：含电话、地址或门禁信息`);
  if (/不支持/.test(card.reason)) problems.push(`${card.id}：措辞用“有什么危害、为什么不建议”，不说“不支持”`);
  if (card.status === "reviewed" && !card.sources.length) problems.push(`${card.id}：已审核的卡片至少要有一个出处`);
  if (card.status === "reviewed" && (!card.reviewer || !card.reviewedAt)) problems.push(`${card.id}：已审核的卡片要有审核人和审核日期`);
  if (card.sources.some((source) => source.tier === "VET") && card.status !== "reviewed") problems.push(`${card.id}：兽医出处的卡片应为已审核状态`);
  if (card.library !== card.id[0]) problems.push(`${card.id}：id 前缀与库不一致`);
  if (card.lead && !card.poison) problems.push(`${card.id}：只有毒物卡片才写开头说法（lead）`);
  if (new Set(card.entities).size !== card.entities.length) problems.push(`${card.id}：检索词重复`);
  const symptomLevel = (SYMPTOM_LEVELS as readonly string[]).includes(card.level);
  if (card.library === "C") {
    if (!symptomLevel) problems.push(`${card.id}：症状卡片的等级只能是 emergency / vet_soon / routine`);
    if (!card.observe?.length || !card.redFlags?.length) problems.push(`${card.id}：症状卡片要写观察事项和就医信号`);
    if (card.poison) problems.push(`${card.id}：症状卡片不能标为毒物`);
    // 症状卡片只写观察和就医信号，不写喂药、用药（药名和用法只照主人转述的兽医医嘱）
    if ([card.reason, ...(card.observe ?? []), ...(card.redFlags ?? [])].some((text) => /(?:喂|给|涂|滴|吃)[^，。；]{0,4}药(?!盒|品名称)|用药|药物治疗|处方/.test(text))) problems.push(`${card.id}：症状卡片不写喂药、用药建议`);
  } else {
    if (symptomLevel) problems.push(`${card.id}：只有症状卡片（C 库）才用 emergency / vet_soon / routine 等级`);
    if (card.observe || card.redFlags) problems.push(`${card.id}：观察事项和就医信号只用于症状卡片（C 库）`);
  }
  return problems;
}

/** 一组卡片的自检：每张卡片的问题，加上 id 重复、检索词与其他卡片冲突。 */
export function lintKnowledgeSet(cards: KnowledgeCard[], terms: AmbiguityTerm[] = []): string[] {
  const problems = cards.flatMap(lintKnowledgeCard);
  const seen = new Map<string, string>();
  for (const card of cards) {
    if (seen.has(card.id)) problems.push(`${card.id}：id 重复`);
    seen.set(card.id, card.id);
  }
  // 同一个检索词出现在两张物种范围重叠的卡片里，提醒会重复
  const owners = new Map<string, KnowledgeCard[]>();
  for (const card of cards.filter((item) => item.status !== "retired")) for (const entity of card.entities) owners.set(`${card.library}:${entity}`, [...(owners.get(`${card.library}:${entity}`) ?? []), card]);
  for (const [entity, list] of owners) {
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i]; const b = list[j];
      const overlap = a.species.includes("any") || b.species.includes("any") || a.species.some((kind) => b.species.includes(kind));
      if (overlap) problems.push(`检索词“${entity.slice(2)}”同时出现在 ${a.id} 和 ${b.id}，物种范围重叠`);
    }
  }
  for (const term of terms) {
    try { new RegExp(term.resolvedBy); } catch { problems.push(`${term.id}：resolvedBy 不是合法的正则`); }
    if (forbiddenCareAdvice.test(`${term.question}${term.options.map((option) => option.value).join("")}`)) problems.push(`${term.id}：含剂量、诊断或用药建议类字眼`);
  }
  return problems;
}
