/** 历史会话的标题：用一句话概括这次任务的内容（宠物 + 要做的事），不依赖模型，结果稳定。 */
const TASK_WORDS: Record<string, string> = { FEED: "喂食", WATER: "换水", LITTER: "清洁", OBSERVE: "观察", VENTILATE: "通风", PICKUP: "收物品" };
const MAX_TITLE = 24;

const clip = (text: string, max = MAX_TITLE) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** 协议内容里的任务（不含签到、签退）翻成中文短词，保持协议里的顺序。 */
export function taskWordsFromContract(content: unknown): string[] {
  const tasks = content && typeof content === "object" && !Array.isArray(content) ? (content as { tasks?: unknown }).tasks : undefined;
  if (!Array.isArray(tasks)) return [];
  const words: string[] = [];
  for (const task of tasks) {
    const code = task && typeof task === "object" ? String((task as { code?: unknown }).code ?? "").toUpperCase() : "";
    const word = TASK_WORDS[code];
    if (word && !words.includes(word)) words.push(word);
  }
  return words;
}

export function summarizeSession(input: {
  petName?: string | null; petSpecies?: string | null; taskWords?: string[]; hasOrder?: boolean; hasRequest?: boolean;
  petDraftNames?: string[]; firstUserMessage?: string | null;
}): string {
  // 没有名字时用物种（如“狗”），比“宠物”更具体
  const name = input.petName?.trim() || input.petDraftNames?.find((item) => item?.trim())?.trim() || input.petSpecies?.trim() || undefined;
  if (input.taskWords?.length) return clip(`${name ?? "宠物"} · 上门${input.taskWords.join("、")}`);
  if (input.hasOrder || input.hasRequest) return clip(`${name ?? "宠物"} · 上门照护`);
  const drafts = (input.petDraftNames ?? []).map((item) => item?.trim()).filter(Boolean);
  if (drafts.length) return clip(`${drafts.join("、")} · 建立宠物档案`);
  const first = input.firstUserMessage?.replace(/\s+/g, " ").trim();
  if (first) return clip(first, 18);
  return "新对话";
}
