import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  conversationResponseSchema, conversationStateSchema, extractionResultSchema, parsedRequestSchema,
  type ConversationCard, type ConversationDomainServices, type ConversationResponse, type ConversationState,
  type ConversationStreamEvent, type PetConversationDraft, type RequestConversationDraft,
} from "@/lib/contracts";
import { isHomeVisitService, speciesKind } from "@/lib/contracts/service-type";
import { askablePetFields, petDraftLabel, quickRepliesForState } from "./question-flow";
import { detectSpeciesMention, extractConversation } from "@/server/ai/conversation-extractor";
import { generateConversationReply } from "@/server/ai/conversation-reply";
import { assessRequestSafety, dangerTaboos, safetyText } from "@/server/ai/request-safety";
import { recordKnowledgeFeedback } from "@/server/knowledge/store";
import { healthText, planHealthRequest } from "@/server/ai/health-plan";
import type { LlmAdapter } from "@/server/ai/llm";
import type { AgentExecutionStore } from "./execution-store";
import { redactAgentText, type AgentToolHandler } from "./coordinator";

const messageInputSchema = z.object({ conversationId: z.string().min(1), messageId: z.string().min(1), message: z.string().min(1).max(10_000) }).strict();
const confirmInputSchema = z.object({ conversationId: z.string().min(1), draftId: z.string().min(1), draftRevision: z.number().int().positive() }).strict();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const petQuestions = {
  name: "它叫什么名字？", species: "它是什么动物？", color: "它是什么毛色？", birthApprox: "它大约几岁？",
  personality: "它平时是什么性格？", diet: "它平时吃什么、每次吃多少？", taboos: "它有哪些饮食或照护禁忌？",
  careNotes: "还有哪些照护注意事项？没有也可以直接说明。",
} as const;
const requestFieldLabels: Record<string, string> = {
  preferredStart: "服务时间", serviceAddressRef: "服务地点", budgetCents: "预算", petId: "宠物信息",
  durationMinutes: "服务时长", foodLocationRef: "食物位置", serviceType: "服务类型",
};
const requestQuestions = {
  serviceAddressRef: "请在确认卡上选择服务地点（至少确认到区）。", preferredStart: "你希望哪天、几点开始服务？",
  budgetCents: "请确认本次服务的预算或报价。", petId: "这次要照护哪只已确认的宠物？",
  foodLocationRef: "食物放在哪里？请在地址授权后补充一个给宠托师看的取食位置。",
  durationMinutes: "本次服务预计需要多长时间？", serviceType: "想要哪种服务：上门喂养、洗护美容，还是遛狗？",
} as const;
type ProgressReporter = (message: string) => void;

type StreamSignal =
  | { type: "status"; message: string }
  | { type: "result"; response: ConversationResponse }
  | { type: "failure" };

function createStreamQueue<T>() {
  const values: T[] = [];
  const waiters: Array<(value: IteratorResult<T>) => void> = [];
  let closed = false;
  return {
    push(value: T) {
      const waiter = waiters.shift();
      if (waiter) waiter({ value, done: false });
      else values.push(value);
    },
    close() {
      closed = true;
      while (waiters.length) waiters.shift()?.({ value: undefined as T, done: true });
    },
    next(): Promise<IteratorResult<T>> {
      const value = values.shift();
      if (value !== undefined) return Promise.resolve({ value, done: false });
      if (closed) return Promise.resolve({ value: undefined as T, done: true });
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}
/** 同一个字段按物种换说法：鸟问羽色、鱼问体色，不再对所有宠物都问“毛色”。 */
function petQuestionFor(draft: PetConversationDraft, field: string): string {
  const base = petQuestions[field as keyof typeof petQuestions];
  if (field !== "color") return base;
  const kind = speciesKind(draft.fields.species);
  return kind === "bird" ? "它的羽毛是什么颜色？" : kind === "fish" ? "它是什么颜色或品种？" : kind === "other" && draft.fields.species ? "它的外观是什么颜色？" : base;
}
function missingPetFields(draft: PetConversationDraft): string[] {
  // 名字不是必填项：没取名也能保存档案和发布任务，确认时会按毛色/种类自动称呼
  return Object.keys(petQuestions).filter((key) => key !== "name" && !draft.fields[key as keyof typeof petQuestions]);
}
function replyForTurn(input: {
  message: string;
  petDraftCount: number;
  hasRequest: boolean;
  existingPetCount: number;
  question?: string;
  hasHealthNote: boolean;
  unsupportedService: boolean;
  missingLabels?: string[];
}): string {
  if (input.unsupportedService) return "寄养、训练这类需求，目前通过上门服务来满足：上门喂养照护、洗护美容、遛狗，宠物不舒服时还可以上门观察、按兽医医嘱喂药。告诉我宠物的情况，我来帮你规划。";
  // 回复要短：只追问缺的那一项，不复述已知信息，不写“仅为草稿、价格协议需确认”之类套话
  if (input.question) return input.question;
  if (/^(?:你好|您好|嗨|hello|hi)[！!。,.，\s]*$/i.test(input.message.trim()) && !input.petDraftCount) return "你好！告诉我宠物是什么动物，以及想要上门喂养、洗护美容还是遛狗。";
  if (input.petDraftCount || input.hasRequest) return input.hasHealthNote ? "已记下（健康信息只记录你的原话）。请核对卡片并确认。" : "已整理好，请核对卡片并确认。";
  return input.existingPetCount ? "这次要照护哪只宠物、想要什么服务？" : "你的宠物是什么动物？想要什么服务（上门喂养、洗护美容、遛狗）？";
}
export function requestMissingFields(known: RequestConversationDraft["known"]): string[] {
  const missing = Object.keys(requestQuestions).filter((key) => key !== "durationMinutes" && (key !== "foodLocationRef" || known.feedingAmountG !== undefined) && known[key as keyof typeof known] === undefined);
  if (known.durationMinutes === undefined && known.preferredEnd === undefined) missing.push("durationMinutes");
  return missing;
}

export function createConversationService(options: {
  services: ConversationDomainServices;
  store: AgentExecutionStore;
  adapter?: LlmAdapter;
}) {
  const { services, store } = options;
  const turns = new Map<string, Promise<void>>();
  async function serial<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    const result = (turns.get(conversationId) ?? Promise.resolve()).then(operation);
    const tail = result.then(() => undefined, () => undefined);
    turns.set(conversationId, tail);
    try { return await result; }
    finally { if (turns.get(conversationId) === tail) turns.delete(conversationId); }
  }
  async function readOwned(conversationId: string, actorId: string) {
    try {
      const state = conversationStateSchema.parse(await services.readConversation(conversationId, actorId));
      if (state.ownerId !== actorId || state.conversationId !== conversationId) throw new Error("scope mismatch");
      return state;
    } catch { throw new Error("CONVERSATION_ACCESS_DENIED"); }
  }
  async function respond(raw: unknown, actorId: string, reportProgress?: ProgressReporter): Promise<ConversationResponse> {
    const input = messageInputSchema.parse(raw);
    reportProgress?.("正在读取会话和宠物档案");
    await readOwned(input.conversationId, actorId);
    return store.runEvent(`dialogue:${input.conversationId}:${input.messageId}`, hash(`${actorId}:${input.message}`), () => serial(input.conversationId, async () => {
      reportProgress?.("正在理解你这次描述");
      const state = await readOwned(input.conversationId, actorId);
      reportProgress?.("正在提取照护需求和宠物信息");
      const active = state.petDrafts.find((draft) => draft.draftId === state.activePetDraftId && !draft.confirmedPetId)
        ?? state.petDrafts.find((draft) => !draft.confirmedPetId && askablePetFields(draft).length > 0);
      // 安全与歧义检查和资料提取同时进行（互不依赖），不增加等待时间
      const knownSpecies = [...state.context.pets.map((pet) => pet.species), ...state.petDrafts.map((draft) => draft.fields.species)].filter((value): value is string => Boolean(value));
      const safetyPromise = assessRequestSafety({ message: input.message, species: knownSpecies, adapter: options.adapter, userId: actorId }).catch(() => undefined);
      const healthPromise = planHealthRequest({ message: input.message, species: knownSpecies[0], adapter: options.adapter, userId: actorId }).catch(() => undefined);
      const extracted = extractionResultSchema.parse(await extractConversation({
        message: input.message,
        userId: actorId,
        context: {
          ...state.context,
          known: state.requestDraft?.known ?? state.context.known,
          sourceSpans: state.requestDraft?.sourceSpans ?? state.context.sourceSpans,
          ...(active ? { activePet: { fields: active.fields, sourceSpans: active.sourceSpans, askedField: askablePetFields(active)[0] as keyof typeof petQuestions } } : {}),
        }, adapter: options.adapter,
      }));
      // 宠物不舒服/要喂药：属于“上门观察 + 按医嘱喂药”，不是范围外（诊断、开药、治疗仍不做）
      const health = await healthPromise;
      const result = health && extracted.unsupportedService ? { ...extracted, unsupportedService: false } : extracted;
      const drafts = structuredClone(state.petDrafts);
      const changed: PetConversationDraft[] = [];
      if (!result.unsupportedService) for (const pet of result.pets) {
        const available = drafts.filter((draft) => !draft.confirmedPetId && !changed.includes(draft));
        const matches = pet.fields.name ? available.filter((draft) => draft.fields.name === pet.fields.name) : [];
        const previous = matches.length === 1 ? matches[0]
          : available.find((draft) => draft.draftId === active?.draftId && (!pet.fields.name || !draft.fields.name))
            ?? available.find((draft) => !draft.fields.name);
        const draft: PetConversationDraft = previous ?? { draftId: `pet-draft-${randomUUID()}`, revision: 0, fields: {}, sourceSpans: [], missingFields: [] };
        draft.fields = { ...draft.fields, ...Object.fromEntries(Object.entries(pet.fields).filter(([, value]) => value !== undefined)) };
        draft.sourceSpans = [...draft.sourceSpans.filter((span) => !pet.sourceSpans.some((next) => next.field === span.field)), ...pet.sourceSpans];
        draft.revision++;
        draft.missingFields = missingPetFields(draft);
        if (!previous) drafts.push(draft);
        changed.push(draft);
      }
      // 上一轮追问的是饮食禁忌/注意事项，这一轮的回复没有提到：按“没有”记录，不再重复追问
      if (!result.unsupportedService && active) {
        const asked = askablePetFields(active)[0];
        const draft = drafts.find((item) => item.draftId === active.draftId);
        if (draft && (asked === "taboos" || asked === "careNotes") && !draft.fields[asked]) {
          draft.fields = { ...draft.fields, [asked]: "没有" };
          draft.sourceSpans = [...draft.sourceSpans.filter((span) => span.field !== asked), { field: asked, text: "未提及，按没有记录", source: "owner_message" }];
          draft.revision++; draft.missingFields = missingPetFields(draft);
          if (!changed.includes(draft)) changed.push(draft);
        }
      }
      // 主人只说了“我要喂狗”之类：没有任何宠物档案时，先放一张只带物种的待确认草稿，追问名字等信息。
      const mention = detectSpeciesMention(input.message);
      if (!result.unsupportedService && !result.pets.length && !state.context.pets.length && !drafts.some((draft) => !draft.confirmedPetId)
        && isHomeVisitService(result.request.known.serviceType)) {
        const draft: PetConversationDraft = { draftId: `pet-draft-${randomUUID()}`, revision: 1, fields: mention ? { species: mention.species } : {},
          sourceSpans: mention ? [{ field: "species", text: mention.quote, source: "owner_message" }] : [], missingFields: [] };
        draft.missingFields = missingPetFields(draft);
        drafts.push(draft); changed.push(draft);
      }
      const safety = result.unsupportedService ? undefined : await safetyPromise;
      // 知识库闭环：真实模型的回答留给兽医审核，知识缺口和漏报记成待处理信号（后台进行，不阻塞回复）
      if (safety?.mode === "real" || health?.mode === "real") void recordKnowledgeFeedback({ message: input.message, species: knownSpecies, safety, health }).catch(() => undefined);
      // 危险的食物/毒物写进宠物的“禁忌”，后面的照护方案会绕开它（只改待确认的草稿，已确认的档案不动）
      if (safety) {
        // “喂我的鹦鹉牛油果”里的食物不是宠物的名字：被提醒的食物词从待确认草稿的名字里拿掉（名字本来就不是必填）
        for (const draft of changed) {
          const name = draft.fields.name;
          if (name && safety.notices.some((item) => item.item === name || item.item.includes(name) || name.includes(item.item))) {
            const { name: _removed, ...rest } = draft.fields; void _removed;
            draft.fields = rest; draft.sourceSpans = draft.sourceSpans.filter((span) => span.field !== "name"); draft.revision++; draft.missingFields = missingPetFields(draft);
          }
        }
        const targets = changed.length ? changed : drafts.filter((draft) => !draft.confirmedPetId).slice(-1);
        for (const taboo of dangerTaboos(safety)) for (const draft of targets) {
          const current = draft.fields.taboos && draft.fields.taboos !== "没有" ? draft.fields.taboos : "";
          if (current.includes(taboo) || current.includes(taboo.replace(/^不建议喂|（平台提醒）$/g, ""))) continue;
          const merged = current ? `${current}；${taboo}` : taboo;
          draft.fields = { ...draft.fields, taboos: merged };
          draft.sourceSpans = [...draft.sourceSpans.filter((span) => span.field !== "taboos"), { field: "taboos", text: merged, source: "owner_message" as const }];
          draft.revision++; draft.missingFields = missingPetFields(draft);
          if (!changed.includes(draft)) changed.push(draft);
        }
      }
      const hasRequest = !result.unsupportedService && (Boolean(state.requestDraft) || isHomeVisitService(result.request.known.serviceType));
      let requestDraft = state.requestDraft;
      if (hasRequest) {
        const known = result.request.known;
        const missingRequired = requestMissingFields(known);
        const dateText = result.request.sourceSpans.find((span) => span.field === "preferredDateText")?.text;
        // 已经说过日期、只缺几点：只问几点
        const question = missingRequired.length
          ? (missingRequired[0] === "preferredStart" && dateText ? `${dateText}几点开始？` : requestQuestions[missingRequired[0] as keyof typeof requestQuestions]) : undefined;
        requestDraft = {
          draftId: state.requestDraft?.draftId ?? `request-draft-${randomUUID()}`,
          ...(state.requestId ? { requestId: state.requestId } : {}), known, missingRequired,
          ownerQuestions: question ? [question] : [], sourceSpans: result.request.sourceSpans,
        };
      }
      const cards: ConversationCard[] = [];
      reportProgress?.("正在核对可确认的信息");
      if (!result.unsupportedService) {
        for (const draft of changed) cards.push({ id: draft.draftId, kind: "PET_PROFILE_CONFIRM", mode: result.mode, requiresConfirmation: true, data: draft });
        if (hasRequest && requestDraft) cards.push({ id: requestDraft.draftId, kind: "REQUEST_CONFIRM", mode: result.mode, requiresConfirmation: true, data: requestDraft });
      }
      let question: string | undefined;
      let questionTarget: string | undefined;
      let activePetDraftId = state.activePetDraftId;
      if (!result.unsupportedService) {
        const petFirst = hasRequest && !state.context.pets.length ? drafts.find((draft) => !draft.confirmedPetId && askablePetFields(draft).length) : undefined;
        if (petFirst) {
          activePetDraftId = petFirst.draftId;
          questionTarget = askablePetFields(petFirst)[0];
          { const label = petDraftLabel(petFirst, drafts); question = `${label ? `${label}：` : ""}${petQuestionFor(petFirst, askablePetFields(petFirst)[0])}`; }
        } else if (hasRequest) {
          question = requestDraft?.ownerQuestions[0];
          questionTarget = requestDraft?.missingRequired[0];
        }
        else {
          const incomplete = changed.find((draft) => askablePetFields(draft).length) ?? drafts.find((draft) => !draft.confirmedPetId && askablePetFields(draft).length);
          if (incomplete) {
            activePetDraftId = incomplete.draftId;
            questionTarget = askablePetFields(incomplete)[0];
            { const label = petDraftLabel(incomplete, drafts); question = `${label ? `${label}：` : ""}${petQuestionFor(incomplete, askablePetFields(incomplete)[0])}`; }
          } else if (!drafts.length && !state.context.pets.length) {
            question = "请先告诉我你要照护的宠物是什么动物（名字可以不填）。";
            questionTarget = "species";
          }
        }
      }
      const fallbackText = replyForTurn({ message: input.message, petDraftCount: changed.length, hasRequest,
        existingPetCount: state.context.pets.length, question,
        hasHealthNote: changed.some((draft) => Boolean(draft.fields.healthNotes)), unsupportedService: result.unsupportedService,
        missingLabels: (requestDraft?.missingRequired ?? []).map((field) => requestFieldLabels[field]).filter(Boolean) });
      const next: ConversationState = { ...state, revision: state.revision + 1, petDrafts: drafts, ...(requestDraft ? { requestDraft } : {}), ...(activePetDraftId ? { activePetDraftId } : {}) };
      reportProgress?.("正在生成最终回复");
      const history = await services.readConversationHistory(input.conversationId, actorId, 8).catch(() => []);
      // 有安全提醒或需要先澄清的词：用提醒 + 澄清问题作为回复（不再让模型另写一句，省一次调用）
      const notice = safety ? safetyText(safety) : "";
      const clarification = safety?.clarification;
      const healthQuestion = clarification?.question ?? (health ? (hasRequest ? question : undefined) : question);
      const specialReply = Boolean(notice || clarification || health);
      const reply = specialReply
        ? { text: [notice, health ? healthText(health, { offerService: !hasRequest }) : "", healthQuestion].filter(Boolean).join("\n"), question: clarification?.question ?? question,
          mode: ((safety?.mode === "real" || health?.mode === "real") ? "real" : "fake") as "real" | "fake", fallbackReason: safety?.fallbackReason ?? health?.fallbackReason }
        : await generateConversationReply({ message: input.message, history, state: next,
          question, questionTarget, unsupportedService: result.unsupportedService, fallbackText, adapter: options.adapter });
      // A saves the conversation and its pre-authorized request draft in one transaction.
      try {
        const parsed = hasRequest && state.requestId && requestDraft
          ? parsedRequestSchema.parse({ requestId: state.requestId, known: requestDraft.known, missingRequired: requestDraft.missingRequired,
            ownerQuestions: requestDraft.ownerQuestions, sourceSpans: requestDraft.sourceSpans,
          }) : undefined;
        reportProgress?.("正在保存待确认草稿");
        await services.saveConversation(next, actorId, state.revision, `dialogue-turn:${input.conversationId}:${input.messageId}`, parsed);
      } catch { throw new Error("CONVERSATION_SAVE_FAILED"); }
      // Once a conversation is bound to an order, let the durable workflow
      // runner inspect this turn.  The runner is best effort here: a model or
      // telemetry outage must never discard the already-saved conversation.
      if (next.orderId) {
        try {
          const { triggerWorkflowStage } = await import("./workflow-runner");
          await triggerWorkflowStage({ orderId: next.orderId, stage: "intake-planning", trigger: "conversation-message", actorId });
        } catch {
          // The order and conversation remain authoritative; the next turn or
          // an explicit stage trigger can retry the AI run.
        }
      }
      return conversationResponseSchema.parse({ conversationId: input.conversationId, revision: next.revision, mode: result.mode,
        replyMode: reply.mode, ...(reply.fallbackReason ? { replyFallbackReason: reply.fallbackReason } : {}),
        text: (() => { const text = redactAgentText(reply.text); const subject = quickRepliesForState(next)?.subject; return subject && !text.includes(subject) ? `${subject}：${text}` : text; })(), cards, ...(reply.question ? { question: reply.question } : {}), unsupportedService: result.unsupportedService,
        ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
        ...(!result.unsupportedService && clarification ? { quickReplies: { target: "clarify", kind: "choice" as const, items: clarification.options.slice(0, 3) } }
          : !result.unsupportedService && health && !hasRequest && health.urgency !== "emergency" ? { quickReplies: { target: "healthPlan", kind: "choice" as const, items: [
            { label: "安排上门观察", value: "帮我安排宠托师上门照顾我的宠物，观察症状，必要时按兽医医嘱喂药" }, { label: "先不用，我去看兽医", value: "先不用，我先带它去看兽医" } ] } }
          : !result.unsupportedService && quickRepliesForState(next) ? { quickReplies: quickRepliesForState(next) } : {}),
      });
    }));
  }
  return {
    respond,
    async confirmPet(raw: unknown, actorId: string): Promise<{ petId: string }> {
      const input = confirmInputSchema.parse(raw);
      return serial(input.conversationId, async () => {
        await readOwned(input.conversationId, actorId);
        try {
          return await services.confirmPetDraft(input, actorId, `confirm-pet:${input.conversationId}:${input.draftId}:${input.draftRevision}`);
        } catch (error) {
          // 草稿还不能确认（缺名字等）是可预期的输入问题，原样交给接口层返回 400，不要伪装成“服务不可用”
          const code = (error as { code?: unknown } | null)?.code;
          if (code === "INVALID_INPUT" || code === "NOT_FOUND" || code === "FORBIDDEN") throw error;
          throw new Error("PET_DRAFT_CONFIRMATION_FAILED");
        }
      });
    },
    async *stream(raw: unknown, actorId: string): AsyncGenerator<ConversationStreamEvent> {
      const queue = createStreamQueue<StreamSignal>();
      void respond(raw, actorId, (message) => queue.push({ type: "status", message }))
        .then((response) => queue.push({ type: "result", response }), () => queue.push({ type: "failure" }))
        .finally(() => queue.close());
      while (true) {
        const next = await queue.next();
        if (next.done) return;
        if (next.value.type === "status") {
          yield next.value;
          continue;
        }
        if (next.value.type === "failure") {
          yield { type: "error", code: "CONVERSATION_FAILED" };
          return;
        }
        const response = next.value.response;
        const characters = Array.from(response.text);
        for (let offset = 0; offset < characters.length; offset += 12) yield { type: "text", delta: characters.slice(offset, offset + 12).join("") };
        for (const card of response.cards) yield { type: "card", card };
        yield { type: "done", response };
        return;
      }
    },
  };
}

/** Registered only after A supplies request-reference authorization to the B1 coordinator. */
export function createParseRequestTool(services: Pick<ConversationDomainServices, "saveParsedRequest" | "readRequestForParsing">, adapter?: LlmAdapter): AgentToolHandler {
  return async (input, execution) => {
    let request: Awaited<ReturnType<ConversationDomainServices["readRequestForParsing"]>>;
    try { request = await services.readRequestForParsing(String(input.requestId), execution.event.actorId); }
    catch { throw new Error("REQUEST_SOURCE_NOT_AUTHORIZED"); }
    if (request.requestId !== input.requestId || request.orderId !== input.orderId || request.orderId !== execution.event.orderId) throw new Error("REQUEST_SOURCE_SCOPE_MISMATCH");
    // rawText/known in a model-selected call are not facts. Read both from A's authenticated domain service.
    const result = await extractConversation({ message: request.rawText, context: request.context, adapter });
    if (result.unsupportedService) throw new Error("UNSUPPORTED_SERVICE_OUT_OF_SCOPE");
    const missingRequired = requestMissingFields(result.request.known);
    const parsed = parsedRequestSchema.parse({ requestId: input.requestId, known: result.request.known, sourceSpans: result.request.sourceSpans,
      missingRequired, ownerQuestions: missingRequired.length ? [requestQuestions[missingRequired[0] as keyof typeof requestQuestions]] : [],
    });
    try { await services.saveParsedRequest(parsed.requestId, execution.event.actorId, parsed, execution.idempotencyKey); }
    catch { throw new Error("REQUEST_DRAFT_SAVE_FAILED"); }
    return parsed;
  };
}
