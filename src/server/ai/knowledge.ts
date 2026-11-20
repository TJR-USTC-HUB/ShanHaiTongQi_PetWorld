import { z } from "zod";
import { ambiguityTermSchema, knowledgeCardSchema, type AmbiguityTerm, type KnowledgeCard, type KnowledgeKind, type KnowledgeLibrary } from "@/lib/contracts/knowledge";
import seedCardsJson from "../../../knowledge/food-hazards.json";
import seedSymptomsJson from "../../../knowledge/symptoms.json";
import seedTermsJson from "../../../knowledge/ambiguity.json";

/**
 * 知识库（RAG）检索：纯函数，不碰数据库。
 *  - 种子卡片在仓库 knowledge/ 下，随代码发布，是没有数据库时的兜底；
 *  - 运行时由 src/server/knowledge/store.ts 从数据库读出兽医审核后的版本，通过 setKnowledgeOverlay 覆盖到这里；
 *  - 检索第一阶段用“物种类别 + 检索词匹配”，卡片少、可解释、毫秒级，不需要向量库。
 */
export const SEED_CARDS: readonly KnowledgeCard[] = Object.freeze(z.array(knowledgeCardSchema).parse([...seedCardsJson, ...seedSymptomsJson]));
export const SEED_TERMS: readonly AmbiguityTerm[] = Object.freeze(z.array(ambiguityTermSchema).parse(seedTermsJson));

let overlay: KnowledgeCard[] | null = null;

/** 数据库里的有效卡片（同 id 覆盖种子，新增的追加）；传 null 恢复为只用种子。 */
export function setKnowledgeOverlay(cards: KnowledgeCard[] | null) { overlay = cards; }

type KnowledgeLoader = () => Promise<KnowledgeCard[] | null>;
let loader: KnowledgeLoader | null = null;
let loadedAt = 0;
let inflight: Promise<void> | null = null;
/** 数据层注册读取函数（store.ts）；ai 层不直接依赖数据库。 */
export function registerKnowledgeLoader(fn: KnowledgeLoader | null) { loader = fn; loadedAt = 0; }
/** 审核后调用：下一次检索前重新读取。 */
export function invalidateKnowledge() { loadedAt = 0; }
/** 按需刷新（默认 60 秒内不重复读）；读取失败就继续用上一次的结果或种子。 */
export async function refreshKnowledge(maxAgeMs = 60_000) {
  if (!loader || Date.now() - loadedAt < maxAgeMs) return;
  const current = loader;
  inflight ??= (async () => {
    try { const cards = await current(); if (cards) overlay = cards; }
    catch { /* 数据库不可用：继续用种子卡片 */ }
    finally { loadedAt = Date.now(); inflight = null; }
  })();
  await inflight;
}

/** 当前生效的卡片：去掉已下线的。 */
export function activeCards(library?: KnowledgeLibrary): KnowledgeCard[] {
  const byId = new Map<string, KnowledgeCard>(SEED_CARDS.map((card) => [card.id, card]));
  for (const card of overlay ?? []) byId.set(card.id, card);
  return [...byId.values()].filter((card) => card.status !== "retired" && (!library || card.library === library));
}
export function ambiguityTerms(): AmbiguityTerm[] { return [...SEED_TERMS]; }

/** 卡片是否适用于这些物种类别；类别未知（any）时所有卡片都适用。 */
export function cardApplies(card: KnowledgeCard, kinds: ReadonlySet<KnowledgeKind>): boolean {
  return card.species.includes("any") || kinds.has("any") || card.species.some((kind) => kinds.has(kind));
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 卡片的检索正则：长词优先，保证“发芽的土豆”先于“土豆芽”这类短词被匹配到。 */
export function cardPattern(card: KnowledgeCard): RegExp {
  return new RegExp([...card.entities].sort((a, b) => b.length - a.length).map(escape).join("|"));
}

const LEVEL_RANK: Record<KnowledgeCard["level"], number> = { emergency: 4, danger: 3, vet_soon: 2, caution: 1, routine: 0 };
const levelRank = (level: KnowledgeCard["level"]) => LEVEL_RANK[level];
/** 按原话检索卡片：命中检索词、适用于这些物种；越紧急、越危险的排越前。 */
export function retrieveCards(input: { text: string; kinds: ReadonlySet<KnowledgeKind>; library?: KnowledgeLibrary; limit?: number; cards?: KnowledgeCard[] }): KnowledgeCard[] {
  const cards = input.cards ?? activeCards(input.library ?? "A");
  return cards
    .filter((card) => (!input.library || card.library === input.library) && cardApplies(card, input.kinds) && cardPattern(card).test(input.text))
    .sort((a, b) => levelRank(b.level) - levelRank(a.level))
    .slice(0, input.limit ?? 6);
}

/** 放进提示词的参考资料：只给 id、对象、等级和原因，不放出处原文。 */
export function cardsToPrompt(cards: KnowledgeCard[]) {
  return cards.map((card) => ({ cardId: card.id, item: card.item, level: card.level, reason: card.reason, species: card.species, reviewed: card.status === "reviewed", ...(card.observe ? { observe: card.observe } : {}), ...(card.redFlags ? { redFlags: card.redFlags } : {}) }));
}

/** 给主人看的“依据”说明：只对兽医审核过的卡片给出。 */
export function cardBasis(card: KnowledgeCard): string | undefined {
  if (card.status !== "reviewed") return undefined;
  const source = card.sources.find((item) => item.tier === "VET") ?? card.sources[0];
  return source ? `依据：${source.title}（${card.reviewer ?? "兽医"}审核）` : undefined;
}
