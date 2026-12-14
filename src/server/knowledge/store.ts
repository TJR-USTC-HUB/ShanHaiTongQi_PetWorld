import { createHash } from "node:crypto";
import { Prisma, type KnowledgeCard as CardRow } from "@prisma/client";
import { prisma } from "@/server/db";
import { forbiddenCareAdvice, knowledgeCardSchema, lintKnowledgeCard, type KnowledgeCard } from "@/lib/contracts/knowledge";
import { SEED_CARDS, invalidateKnowledge, registerKnowledgeLoader } from "@/server/ai/knowledge";
import { draftCardFromSignal, libraryForSignal } from "@/server/ai/knowledge-draft";
import type { LlmAdapter } from "@/server/ai/llm";
import { safetyText, type SafetyAssessment } from "@/server/ai/request-safety";
import { healthText, symptomWord, type HealthPlan } from "@/server/ai/health-plan";
import { normalizeSpecies, speciesKind } from "@/lib/contracts/service-type";
import { redactAgentText } from "@/server/agent/coordinator";
import { recordAdminAction } from "@/server/admin/audit";
import { OrderError } from "@/server/orders/state-machine";

/**
 * 知识库的数据层：卡片（种子 + 兽医审核后的版本）、审核记录、待处理信号、回答审核。
 * 兽医用后台“审核员”账号（AdminRole.REVIEWER）登录审核；所有审核写 KnowledgeReview 和 AdminActionLog。
 */
type Db = typeof prisma;
type Tx = Prisma.TransactionClient;
type Reviewer = { id: string; displayName: string };
export type KnowledgeCardListRow = { card: KnowledgeCard; origin: CardRow["origin"]; updatedAt: Date };

const STATUS = { draft: "DRAFT", reviewed: "REVIEWED", retired: "RETIRED" } as const;
const today = () => new Date().toISOString().slice(0, 10);
const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

export function rowToCard(row: Pick<CardRow, "id" | "status" | "version" | "content">): KnowledgeCard {
  const parsed = knowledgeCardSchema.parse(row.content);
  return { ...parsed, id: row.id, status: row.status === "REVIEWED" ? "reviewed" : row.status === "RETIRED" ? "retired" : "draft", version: row.version };
}

/** 把仓库里的种子卡片写进数据库（已有的不覆盖，保留兽医的修改）。 */
export async function syncSeedCards(db: Db | Tx = prisma) {
  const result = await db.knowledgeCard.createMany({ skipDuplicates: true, data: SEED_CARDS.map((card) => ({ id: card.id, library: card.library, status: STATUS[card.status], origin: "SEED" as const, content: card as unknown as Prisma.InputJsonValue, version: card.version })) });
  return { created: result.count };
}

/** 运行时生效的卡片：种子卡片的数据库版本（含已下线，用来覆盖种子），加兽医审核通过的新卡片；信号起草的草稿和后台已归档/停用的卡片不生效。 */
export async function loadActiveCardsFromDb(db: Db = prisma): Promise<KnowledgeCard[]> {
  const [rows, blockedStates] = await Promise.all([
    db.knowledgeCard.findMany({ where: { OR: [{ origin: "SEED" }, { status: { in: ["REVIEWED", "RETIRED"] } }] } }),
    db.managedRecordState.findMany({
      where: { resource: "knowledge-cards", OR: [{ archivedAt: { not: null } }, { disabledAt: { not: null } }] },
      select: { recordId: true },
    }),
  ]);
  const blocked = new Set(blockedStates.map((row) => row.recordId));
  const seen = new Set<string>();
  const cards = rows.flatMap((row) => {
    try {
      const card = rowToCard(row);
      seen.add(card.id);
      return [blocked.has(card.id) ? { ...card, status: "retired" as const } : card];
    } catch {
      return [];
    }
  });
  for (const seed of SEED_CARDS) {
    if (blocked.has(seed.id) && !seen.has(seed.id)) {
      cards.push({ ...seed, status: "retired" });
    }
  }
  return cards;
}
// 单元测试默认只用种子卡片（KNOWLEDGE_DB=on 时才读数据库），避免测试之间互相影响
registerKnowledgeLoader(process.env.NODE_ENV === "test" && process.env.KNOWLEDGE_DB !== "on" ? null : () => loadActiveCardsFromDb());

/** 管理端目录：只读本库 KnowledgeCard，不自动导入仓库 knowledge/ 种子。 */
export async function queryKnowledgeCardsFromDb(input: { library?: string; status?: string; q?: string } = {}, db: Db = prisma) {
  const status = input.status && ["DRAFT", "REVIEWED", "RETIRED"].includes(input.status) ? input.status as CardRow["status"] : undefined;
  const rows = await db.knowledgeCard.findMany({ where: { ...(input.library ? { library: input.library } : {}), ...(status ? { status } : {}) }, orderBy: [{ status: "asc" }, { updatedAt: "desc" }], take: 500 });
  const q = input.q?.trim();
  const cards = rows.flatMap((row) => { try { return [{ card: rowToCard(row), origin: row.origin, updatedAt: row.updatedAt }]; } catch { return []; } });
  return q ? cards.filter(({ card }) => [card.id, card.item, card.reason, ...card.entities].some((text) => text.includes(q))) : cards;
}

export async function listKnowledgeCards(input: { library?: string; status?: string; q?: string } = {}, db: Db = prisma) {
  return queryKnowledgeCardsFromDb(input, db);
}

function assertClean(card: KnowledgeCard) {
  const problems = lintKnowledgeCard(card);
  if (problems.length) throw new OrderError("CONFLICT", problems.join("；"));
}

/**
 * 兽医审核一张卡片：
 *  - APPROVE：照原样通过（必须已有出处）；
 *  - REVISE：改写后通过（版本号 +1）；
 *  - RETIRE：下线（种子卡片下线后，规则层和模型参考都不再用它）。
 */
export async function reviewKnowledgeCard(input: { cardId: string; reviewer: Reviewer; decision: "APPROVE" | "REVISE" | "RETIRE"; card?: unknown; note?: string; idempotencyKey: string }, db: Db = prisma) {
  if (!input.idempotencyKey || input.idempotencyKey.length > 120) throw new OrderError("CONFLICT", "审核请求缺少幂等标识");
  const note = input.note?.trim().slice(0, 500) || null;
  const result = await db.$transaction(async (tx) => {
    const previous = await tx.knowledgeReview.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (previous) return tx.knowledgeCard.findUniqueOrThrow({ where: { id: previous.cardId } });
    await tx.$queryRaw`SELECT "id" FROM "public"."KnowledgeCard" WHERE "id" = ${input.cardId} FOR UPDATE`;
    const row = await tx.knowledgeCard.findUnique({ where: { id: input.cardId } });
    if (!row) throw new OrderError("NOT_FOUND", "卡片不存在");
    const before = rowToCard(row);
    let after: KnowledgeCard;
    if (input.decision === "RETIRE") after = { ...before, status: "retired" };
    else {
      const proposed = input.decision === "REVISE" ? knowledgeCardSchema.safeParse({ ...before, ...asObject(input.card), id: before.id, library: before.library }) : { success: true as const, data: before };
      if (!proposed.success) throw new OrderError("CONFLICT", `卡片内容不合格：${proposed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")} ${issue.message}`).join("；")}`);
      after = { ...proposed.data, status: "reviewed", reviewer: input.reviewer.displayName, reviewedAt: today(), version: input.decision === "REVISE" ? row.version + 1 : row.version };
      assertClean(after);
    }
    const updated = await tx.knowledgeCard.update({ where: { id: row.id }, data: { status: STATUS[after.status], content: after as unknown as Prisma.InputJsonValue, version: after.version, reviewerId: input.reviewer.id, reviewedAt: new Date() } });
    await tx.knowledgeReview.create({ data: { cardId: row.id, reviewerId: input.reviewer.id, decision: input.decision, before: before as unknown as Prisma.InputJsonValue, after: after as unknown as Prisma.InputJsonValue, note, idempotencyKey: input.idempotencyKey } });
    await recordAdminAction({ adminId: input.reviewer.id, action: `KNOWLEDGE_${input.decision}`, targetType: "KnowledgeCard", targetId: row.id, detail: { version: after.version, status: after.status, ...(note ? { note } : {}) } }, tx);
    return updated;
  });
  invalidateKnowledge();
  return rowToCard(result);
}

/** 兽医直接新写一张卡片（立即生效）。 */
export async function createVetCard(input: { reviewer: Reviewer; card: unknown; note?: string; idempotencyKey: string }, db: Db = prisma) {
  const parsed = knowledgeCardSchema.safeParse({ status: "reviewed", reviewer: input.reviewer.displayName, reviewedAt: today(), version: 1, ...asObject(input.card) });
  if (!parsed.success) throw new OrderError("CONFLICT", `卡片内容不合格：${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")} ${issue.message}`).join("；")}`);
  const card: KnowledgeCard = { ...parsed.data, status: "reviewed", reviewer: input.reviewer.displayName, reviewedAt: today(), version: 1 };
  assertClean(card);
  const result = await db.$transaction(async (tx) => {
    const previous = await tx.knowledgeReview.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (previous) return tx.knowledgeCard.findUniqueOrThrow({ where: { id: previous.cardId } });
    if (await tx.knowledgeCard.findUnique({ where: { id: card.id }, select: { id: true } })) throw new OrderError("CONFLICT", "卡片 id 已存在");
    const created = await tx.knowledgeCard.create({ data: { id: card.id, library: card.library, status: "REVIEWED", origin: "VET", content: card as unknown as Prisma.InputJsonValue, reviewerId: input.reviewer.id, reviewedAt: new Date() } });
    await tx.knowledgeReview.create({ data: { cardId: card.id, reviewerId: input.reviewer.id, decision: "CREATE", before: {}, after: card as unknown as Prisma.InputJsonValue, note: input.note?.trim().slice(0, 500) || null, idempotencyKey: input.idempotencyKey } });
    await recordAdminAction({ adminId: input.reviewer.id, action: "KNOWLEDGE_CREATE", targetType: "KnowledgeCard", targetId: card.id, detail: { library: card.library } }, tx);
    return created;
  });
  invalidateKnowledge();
  return rowToCard(result);
}

// ---------- 待处理信号 ----------

export type SignalType = "OWNER_REJECT" | "UNCOVERED_HAZARD" | "UNCOVERED_SYMPTOM" | "MODEL_MISSED_DANGER" | "EVAL_FAILURE";

/** 记一条信号；同一个 dedupeKey 只记一条，重复出现累加次数（次数多的优先处理）。 */
export async function recordKnowledgeSignal(input: { type: SignalType; text: string; detail?: Record<string, unknown>; orderId?: string; taskId?: string; cardId?: string; dedupeKey: string }, db: Db | Tx = prisma) {
  const text = redactAgentText(input.text).slice(0, 300);
  const detail = JSON.parse(redactAgentText(JSON.stringify(input.detail ?? {}))) as Prisma.InputJsonValue;
  const key = input.dedupeKey.slice(0, 190);
  return db.knowledgeSignal.upsert({
    where: { dedupeKey: key },
    create: { type: input.type, text, detail, orderId: input.orderId ?? null, taskId: input.taskId ?? null, cardId: input.cardId ?? null, dedupeKey: key },
    update: { hits: { increment: 1 } },
  });
}

export async function listKnowledgeSignals(input: { status?: string } = {}, db: Db = prisma) {
  const status = input.status && ["NEW", "DRAFTED", "DISMISSED"].includes(input.status) ? input.status as "NEW" | "DRAFTED" | "DISMISSED" : "NEW";
  return db.knowledgeSignal.findMany({ where: { status }, orderBy: [{ hits: "desc" }, { updatedAt: "desc" }], take: 200 });
}

/** 信号的处理：起草卡片（草稿，等兽医审核）或忽略。 */
export async function handleKnowledgeSignal(input: { signalId: string; reviewer: Reviewer; action: "DRAFT" | "DISMISS"; adapter?: LlmAdapter }, db: Db = prisma) {
  const signal = await db.knowledgeSignal.findUnique({ where: { id: input.signalId } });
  if (!signal) throw new OrderError("NOT_FOUND", "信号不存在");
  if (signal.status !== "NEW") throw new OrderError("CONFLICT", "这条信号已经处理过");
  if (input.action === "DISMISS") {
    const updated = await db.knowledgeSignal.update({ where: { id: signal.id }, data: { status: "DISMISSED" } });
    await recordAdminAction({ adminId: input.reviewer.id, action: "KNOWLEDGE_SIGNAL_DISMISS", targetType: "KnowledgeSignal", targetId: signal.id, detail: { type: signal.type } }, db);
    return { signal: updated };
  }
  if (!libraryForSignal(signal.type)) throw new OrderError("CONFLICT", "这类信号对应的卡片已存在，请直接审核那张卡片或忽略");
  const detail = signal.detail && typeof signal.detail === "object" && !Array.isArray(signal.detail) ? signal.detail as Record<string, unknown> : {};
  const { card, mode } = await draftCardFromSignal({ signal: { id: signal.id, type: signal.type, text: signal.text, detail }, adapter: input.adapter, userId: undefined });
  const result = await db.$transaction(async (tx) => {
    const created = await tx.knowledgeCard.upsert({ where: { id: card.id }, create: { id: card.id, library: card.library, status: "DRAFT", origin: "SIGNAL", content: card as unknown as Prisma.InputJsonValue }, update: {} });
    const updated = await tx.knowledgeSignal.update({ where: { id: signal.id }, data: { status: "DRAFTED", cardId: card.id } });
    await recordAdminAction({ adminId: input.reviewer.id, action: "KNOWLEDGE_SIGNAL_DRAFT", targetType: "KnowledgeSignal", targetId: signal.id, detail: { cardId: card.id, mode } }, tx);
    return { card: rowToCard(created), signal: updated, mode };
  });
  return result;
}

// ---------- 回答审核（训练数据来源） ----------

/** 记录一条模型给主人的回答，等兽医审核；只记真实模型的输出。 */
export async function recordAnswerSample(input: { feature: "request_safety" | "health_plan"; message: string; species?: string[]; output: string; cardIds?: string[] }, db: Db = prisma) {
  const output = input.output.trim();
  if (!output) return null;
  return db.answerReview.create({ data: { feature: input.feature, input: { message: redactAgentText(input.message).slice(0, 500), species: input.species ?? [] }, output: redactAgentText(output).slice(0, 2000), cardIds: input.cardIds ?? [] } });
}

export async function listAnswerReviews(input: { status?: string } = {}, db: Db = prisma) {
  const status = input.status && ["PENDING", "APPROVED", "CORRECTED", "DISCARDED"].includes(input.status) ? input.status as "PENDING" | "APPROVED" | "CORRECTED" | "DISCARDED" : "PENDING";
  return db.answerReview.findMany({ where: { status }, orderBy: { createdAt: "desc" }, take: 200 });
}

/** 兽医审核回答：通过（进入 SFT）、改写（改写版进入 SFT，原回答与改写版组成 DPO 偏好对）、丢弃。 */
export async function reviewAnswer(input: { answerId: string; reviewer: Reviewer; decision: "APPROVE" | "CORRECT" | "DISCARD"; correctedText?: string; note?: string }, db: Db = prisma) {
  const corrected = input.correctedText?.trim() ?? "";
  if (input.decision === "CORRECT") {
    if (corrected.length < 4 || corrected.length > 1000) throw new OrderError("CONFLICT", "请填写 4–1000 字的改写内容");
    // 平台不给剂量、不做诊断：兽医改写也按同一口径，避免把这类内容训练进模型
    if (forbiddenCareAdvice.test(corrected)) throw new OrderError("CONFLICT", "改写里不能出现剂量、诊断或用药建议：平台只说危害、原因和就医信号");
  }
  const status = input.decision === "APPROVE" ? "APPROVED" : input.decision === "CORRECT" ? "CORRECTED" : "DISCARDED";
  const result = await db.answerReview.updateMany({ where: { id: input.answerId, status: "PENDING" }, data: { status, correctedText: input.decision === "CORRECT" ? corrected : null, note: input.note?.trim().slice(0, 500) || null, reviewerId: input.reviewer.id, reviewedAt: new Date() } });
  const row = await db.answerReview.findUnique({ where: { id: input.answerId } });
  if (!row) throw new OrderError("NOT_FOUND", "回答不存在");
  if (!result.count && row.status !== status) throw new OrderError("CONFLICT", "这条回答已经审核过，请刷新");
  if (result.count) await recordAdminAction({ adminId: input.reviewer.id, action: `ANSWER_${input.decision}`, targetType: "AnswerReview", targetId: row.id, detail: { feature: row.feature } }, db);
  return row;
}

/**
 * 对话里的知识库闭环（不阻塞回复）：只处理真实模型的结果。
 *  - 模型报出、知识库里没有卡片的风险 → 知识缺口信号；
 *  - 模型漏掉、由卡片补上的危险提醒 → 漏报信号（用于改进提示词或卡片检索词）；
 *  - 给主人的安全提醒和观察规划 → 回答审核（兽医通过/改写后成为训练数据）。
 */
export async function recordKnowledgeFeedback(input: { message: string; species: string[]; safety?: SafetyAssessment; health?: HealthPlan }, db: Db = prisma) {
  const species = input.species.slice(0, 3);
  const first = species.map((value) => normalizeSpecies(value)).find(Boolean);
  const kind = first ? speciesKind(first) : "any";
  const digest = createHash("sha1").update(input.message).digest("hex").slice(0, 12);
  if (input.safety?.mode === "real") {
    for (const gap of input.safety.uncovered ?? []) {
      await recordKnowledgeSignal({ type: "UNCOVERED_HAZARD", text: `模型提醒“${gap.item}”（${gap.level === "danger" ? "危险" : "注意"}）：${gap.reason}`, detail: { item: gap.item, level: gap.level, reason: gap.reason, kind, example: input.message.slice(0, 120) }, dedupeKey: `uncovered:${kind}:${gap.item}` }, db);
    }
    for (const cardId of input.safety.missedByModel ?? []) {
      await recordKnowledgeSignal({ type: "MODEL_MISSED_DANGER", text: `模型没有提醒、由卡片 ${cardId} 补上：${input.message.slice(0, 120)}`, detail: { kind }, cardId: /^[A-E]-/.test(cardId) ? cardId : undefined, dedupeKey: `missed:${cardId}:${digest}` }, db);
    }
    const text = safetyText(input.safety);
    if (text) await recordAnswerSample({ feature: "request_safety", message: input.message, species, output: text, cardIds: input.safety.cardIds }, db);
  }
  if (input.health?.mode === "real") {
    // 症状知识缺口：模型给了观察规划，但知识库里没有这个物种、这个症状的卡片
    const symptom = symptomWord(input.message);
    if (!input.health.cardIds.length && symptom) {
      await recordKnowledgeSignal({ type: "UNCOVERED_SYMPTOM", text: `没有症状卡片：${kind === "any" ? "未知物种" : kind}「${symptom}」，模型判断为 ${input.health.urgency}`, detail: { symptom, kind, urgency: input.health.urgency, observation: input.health.observation, redFlags: input.health.redFlags, example: input.message.slice(0, 120) }, dedupeKey: `uncovered-symptom:${kind}:${symptom}` }, db);
    }
    await recordAnswerSample({ feature: "health_plan", message: input.message, species, output: healthText(input.health), cardIds: input.health.cardIds }, db);
  }
}
