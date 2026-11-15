import type { ConversationState, PetConversationDraft } from "@/lib/contracts";

/**
 * 对话里“下一个要问什么”和给用户的快捷选项（点选，不用打字）。
 * 规则全在服务端：对话响应和重新打开对话时用同一个函数，选项不会因为刷新丢失。
 */

/** 对话里主动追问的宠物字段：种类（必须）、饮食禁忌、注意事项。毛色、年龄、性格、饮食、名字都是可选的，不追问。主人已经介绍过这只宠物的特征（饮食/禁忌/注意事项/健康）时，不再追问禁忌和注意事项。 */
export const ASKED_PET_FIELDS = ["species", "taboos", "careNotes"] as const;
export function askablePetFields(draft: PetConversationDraft): string[] {
  const has = (...keys: string[]) => keys.some((key) => Boolean((draft.fields as Record<string, unknown>)[key]));
  // 主人已经介绍过饮食、健康或注意事项时，不再追问禁忌/注意事项（没说的就留空，协议里不写）
  const skip = (key: string) => key === "taboos" ? has("diet", "healthNotes", "careNotes") : key === "careNotes" ? has("healthNotes") || (has("personality") && Boolean(draft.fields.taboos && draft.fields.taboos !== "没有")) : false;
  return ASKED_PET_FIELDS.filter((key) => !draft.fields[key] && !skip(key));
}

/**
 * 多只宠物时说清楚现在问的是哪一只：有名字用名字；没名字用“毛色+种类”（黑白斑点狗），
 * 重名或没有特征就用“第 n 只狗”。只有一只宠物草稿时返回空，不加前缀。
 */
export function petDraftLabel(draft: PetConversationDraft, all: PetConversationDraft[]): string {
  const pending = all.filter((item) => !item.confirmedPetId);
  if (pending.length < 2 && !draft.fields.name) return "";
  if (draft.fields.name) return draft.fields.name;
  const species = draft.fields.species ?? "宠物";
  const labelOf = (item: PetConversationDraft) => `${item.fields.color ?? ""}${item.fields.species ?? "宠物"}`;
  const same = pending.filter((item) => labelOf(item) === labelOf(draft));
  if (draft.fields.color && same.length === 1) return labelOf(draft);
  return `第${pending.findIndex((item) => item.draftId === draft.draftId) + 1}只${species}`;
}

export type QuickReplyItem = { label: string; value: string };
export type QuickReplies = {
  /** 多只宠物时正在问的是哪一只（如“黑白斑点狗”“第2只狗”）；只有一只时为空 */
  subject?: string;
  /** 正在追问的字段，如 taboos / preferredStart / serviceAddressRef */
  target: string;
  /** choice：点选项即发送；time：“其他”是日期时间选择；address：由前端列出已保存地址和当前位置；number：“其他”是数字输入 */
  kind: "choice" | "address";
  items: QuickReplyItem[];
  other?: { label: string; input: "text" | "datetime" | "number"; placeholder?: string; prefix?: string; suffix?: string };
};

/** 下一个要追问的字段（与 respond 里选问题的顺序一致）。没有要问的返回 undefined。 */
export function nextQuestion(state: ConversationState): { target: string; draft?: PetConversationDraft } | undefined {
  const unconfirmed = state.petDrafts.filter((draft) => !draft.confirmedPetId);
  const requestDraft = state.requestDraft;
  const petFirst = requestDraft && !state.context.pets.length ? unconfirmed.find((draft) => askablePetFields(draft).length) : undefined;
  if (petFirst) return { target: askablePetFields(petFirst)[0], draft: petFirst };
  if (requestDraft) return requestDraft.missingRequired[0] ? { target: requestDraft.missingRequired[0] } : undefined;
  const incomplete = unconfirmed.find((draft) => askablePetFields(draft).length);
  return incomplete ? { target: askablePetFields(incomplete)[0], draft: incomplete } : undefined;
}
export const nextQuestionTarget = (state: ConversationState): string | undefined => nextQuestion(state)?.target;

const timeOptions = (day: string, walking: boolean): QuickReplyItem[] => (walking
  ? [`${day}早上8点`, `${day}下午5点`, `${day}晚上7点`]
  : [`${day}上午9点`, `${day}下午2点`, `${day}晚上7点`]).map((label) => ({ label, value: label }));

export function quickRepliesFor(target: string | undefined, state: ConversationState): QuickReplies | undefined {
  if (!target) return undefined;
  const known = state.requestDraft?.known;
  switch (target) {
    case "species":
      return { target, kind: "choice", items: ["猫", "狗", "兔子", "鸟", "仓鼠", "乌龟"].map((label) => ({ label, value: `是${label}` })), other: { label: "其他动物", input: "text", placeholder: "如：蛇、刺猬、雪貂" } };
    case "taboos":
      return { target, kind: "choice", items: [
        { label: "没有禁忌", value: "没有饮食禁忌" }, { label: "不能喂零食", value: "不能喂零食" }, { label: "不能吃鸡肉", value: "不能吃鸡肉" }, { label: "对海鲜过敏", value: "对海鲜过敏" },
      ], other: { label: "其他禁忌", input: "text", placeholder: "如：不能吃牛肉" } };
    case "careNotes":
      return { target, kind: "choice", items: [
        { label: "没有特别注意", value: "没有" }, { label: "怕生，保持距离", value: "怕生，保持距离" }, { label: "进门要小声", value: "进门要小声" }, { label: "不要打扰休息", value: "不要打扰它休息" },
      ], other: { label: "其他注意事项", input: "text", placeholder: "如：门要关好" } };
    case "preferredStart": {
      const day = state.requestDraft?.sourceSpans.find((span) => span.field === "preferredDateText")?.text ?? "明天";
      return { target, kind: "choice", items: timeOptions(day, known?.serviceType === "DOG_WALKING"), other: { label: "其他时间", input: "datetime" } };
    }
    case "budgetCents":
      return { target, kind: "choice", items: ["50", "80", "100", "150"].map((amount) => ({ label: `${amount}元`, value: `预算${amount}元` })), other: { label: "其他金额", input: "number", prefix: "预算", suffix: "元" } };
    case "durationMinutes":
      return { target, kind: "choice", items: [{ label: "30分钟", value: "服务30分钟" }, { label: "1小时", value: "服务1小时" }, { label: "2小时", value: "服务2小时" }], other: { label: "其他时长", input: "number", prefix: "服务", suffix: "分钟" } };
    case "petId":
      return state.context.pets.length ? { target, kind: "choice", items: [
        // 两只以上时第一项就是“全部”：一次发布、一份规划，每只各一组任务
        ...(state.context.pets.length >= 2 ? [{ label: "全部都照护", value: "都要照顾" }] : []),
        ...state.context.pets.slice(0, 6).map((pet) => ({ label: pet.name, value: `给${pet.name}` })),
      ] } : undefined;
    case "serviceType":
      return { target, kind: "choice", items: [{ label: "上门喂养照护", value: "我想要上门喂养照护" }, { label: "洗护美容", value: "我想要洗护美容" }, { label: "遛狗", value: "我想要遛狗" }] };
    case "serviceAddressRef":
      // 已保存地址、当前位置、新增地址由前端列出（地址不进入对话和模型）
      return { target, kind: "address", items: [] };
    default:
      return undefined;
  }
}

export function quickRepliesForState(state: ConversationState): QuickReplies | undefined {
  const next = nextQuestion(state);
  const quick = quickRepliesFor(next?.target, state);
  const subject = next?.draft ? petDraftLabel(next.draft, state.petDrafts) : "";
  return quick && subject ? { ...quick, subject } : quick;
}
