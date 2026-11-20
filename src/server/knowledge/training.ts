import { forbiddenCareAdvice, type KnowledgeCard } from "@/lib/contracts/knowledge";

/**
 * 训练数据导出（纯函数）：把兽医审核过的回答和卡片整理成 SFT / DPO 数据，ChatML 消息格式（JSONL 每行一条）。
 * 训练的目标是“说话方式和口径”（危害 + 原因 + 不建议，紧急就医，不诊断、不给剂量），知识仍由知识库提供。
 * 上传到阿里云百炼或在远程服务器用 LLaMA-Factory 训练前，请按对应文档核对字段（见 training/README.md）。
 */
export const TRAINING_SYSTEM_PROMPT = "你是宠物上门照护平台的安全提醒助手。主人说要给宠物喂什么或宠物哪里不舒服时，说明有什么危害、为什么不建议；需要时提醒尽快联系兽医。不做疾病诊断，不推荐药物，不给剂量。";

type Message = { role: "system" | "user" | "assistant"; content: string };
export type SftSample = { messages: Message[]; meta: { source: string; id: string } };
export type DpoSample = { messages: Message[]; chosen: Message; rejected: Message; meta: { source: string; id: string } };
export type ReviewedAnswer = { id: string; feature: string; input: unknown; output: string; status: string; correctedText: string | null };

const KIND_NAME: Record<string, string> = { any: "宠物", cat: "猫", dog: "狗", bird: "鹦鹉", fish: "金鱼", small: "兔子", reptile: "乌龟", other: "宠物" };

function userText(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const { message, species } = input as { message?: unknown; species?: unknown };
  if (typeof message !== "string" || !message.trim()) return undefined;
  const list = Array.isArray(species) ? species.filter((item): item is string => typeof item === "string") : [];
  return list.length ? `${message.trim()}（宠物：${list.join("、")}）` : message.trim();
}
const clean = (text: string) => !forbiddenCareAdvice.test(text);

/** 卡片 → 合成问答：每张已审核卡片按适用物种和检索词各生成一条（最多 3 条），回答用和线上一致的口径。 */
function symptomSample(card: KnowledgeCard): SftSample[] {
  const kinds = card.species.includes("any") ? ["any"] : card.species;
  return kinds.slice(0, 3).flatMap((kind, index) => {
    const word = card.entities[index % card.entities.length];
    const who = KIND_NAME[kind] ?? "宠物";
    const head = card.level === "emergency" ? "这种情况建议立即联系兽医或带它去医院，宠托师上门不能替代就医。" : "我不做诊断；症状持续或加重请尽快带它看兽医。";
    const answer = `${head}${card.reason}。\n上门观察：${(card.observe ?? []).map((line, i) => `${i + 1}）${line}`).join("；")}\n必须就医的信号：${(card.redFlags ?? []).join("；")}`;
    return clean(answer) ? [{ messages: [{ role: "system" as const, content: TRAINING_SYSTEM_PROMPT }, { role: "user" as const, content: `我的${who}${word}了，怎么办` }, { role: "assistant" as const, content: answer }], meta: { source: `card:${card.id}@v${card.version}`, id: `${card.id}-${kind}` } }] : [];
  });
}

export function cardSamples(card: KnowledgeCard): SftSample[] {
  if (card.status === "reviewed" && card.library === "C") return symptomSample(card);
  if (card.status !== "reviewed" || card.library !== "A") return [];
  const kinds = card.species.includes("any") ? ["any"] : card.species;
  return kinds.slice(0, 3).flatMap((kind, index) => {
    const word = card.entities[index % card.entities.length];
    const who = KIND_NAME[kind] ?? "宠物";
    const answer = card.poison
      ? `${card.lead ?? "这类毒物不是药"}，${who}吃了很可能致命，所以不建议喂。你想给它喂的是兽医开的药吗？请告诉我药品名称。`
      : card.level === "danger"
        ? `不建议给${who}喂${word}：${card.reason}。如果已经误食，请尽快联系兽医。`
        : `不建议给${who}喂${word}：${card.reason}。`;
    return clean(answer) ? [{ messages: [{ role: "system" as const, content: TRAINING_SYSTEM_PROMPT }, { role: "user" as const, content: `我想给我的${who}喂${word}` }, { role: "assistant" as const, content: answer }], meta: { source: `card:${card.id}@v${card.version}`, id: `${card.id}-${kind}` } }] : [];
  });
}

export function buildTrainingSets(input: { answers: ReviewedAnswer[]; cards: KnowledgeCard[] }) {
  const sft: SftSample[] = [];
  const dpo: DpoSample[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const answer of input.answers) {
    const user = userText(answer.input);
    if (!user) { skipped.push({ id: answer.id, reason: "缺少主人原话" }); continue; }
    const prompt: Message[] = [{ role: "system", content: TRAINING_SYSTEM_PROMPT }, { role: "user", content: user }];
    if (answer.status === "APPROVED") {
      if (!clean(answer.output)) { skipped.push({ id: answer.id, reason: "含剂量或诊断字眼" }); continue; }
      sft.push({ messages: [...prompt, { role: "assistant", content: answer.output }], meta: { source: `answer:${answer.feature}`, id: answer.id } });
    } else if (answer.status === "CORRECTED" && answer.correctedText) {
      if (!clean(answer.correctedText)) { skipped.push({ id: answer.id, reason: "改写含剂量或诊断字眼" }); continue; }
      sft.push({ messages: [...prompt, { role: "assistant", content: answer.correctedText }], meta: { source: `answer:${answer.feature}:corrected`, id: answer.id } });
      if (answer.correctedText.trim() !== answer.output.trim()) dpo.push({ messages: prompt, chosen: { role: "assistant", content: answer.correctedText }, rejected: { role: "assistant", content: answer.output }, meta: { source: `answer:${answer.feature}`, id: answer.id } });
    }
  }
  for (const card of input.cards) sft.push(...cardSamples(card));
  return { sft, dpo, skipped, stats: { sft: sft.length, dpo: dpo.length, fromCards: sft.filter((item) => item.meta.source.startsWith("card:")).length, skipped: skipped.length } };
}

/** LLaMA-Factory 的 sharegpt 格式（远程服务器用）：去掉 meta，偏好数据用 chosen/rejected。 */
export function toLlamaFactory(sets: ReturnType<typeof buildTrainingSets>) {
  return {
    sft: sets.sft.map((sample) => ({ messages: sample.messages })),
    dpo: sets.dpo.map((sample) => ({ messages: sample.messages, chosen: sample.chosen, rejected: sample.rejected })),
  };
}
