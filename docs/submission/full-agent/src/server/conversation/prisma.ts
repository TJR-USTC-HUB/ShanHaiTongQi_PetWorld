import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { normalizeSpecies } from "@/lib/contracts/service-type";
import {
  conversationContextSchema,
  conversationStateSchema,
  parsedRequestSchema,
  petProfileFieldsSchema,
  petProfileUpdateCardSchema,
  petProfileUpdateDraftSchema,
  type PetProfileUpdateDraft,
  type ConversationDomainServices,
  type ConversationState,
  type ParsedRequest,
} from "@/lib/contracts";
import { prisma as defaultPrisma } from "@/server/db";
import { addressIdFromReference, readOwnedServiceAddress } from "@/server/addresses";
import { areaCentre } from "@/lib/regions";
import { classifySession } from "./session-lifecycle";
import { suggestPetProfileUpdate } from "./profile-update";
import type { LlmAdapter } from "@/server/ai/llm";

type Db = typeof defaultPrisma;
export type ConversationMessageRole = "user" | "assistant" | "system";
export type ConversationMessage = {
  id: string;
  sessionId: string;
  role: ConversationMessageRole;
  text: string;
  card: unknown | null;
  createdAt: Date;
};

export class ConversationPersistenceError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID_INPUT", message: string) {
    super(message);
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function petContext(pet: { id: string; name: string; species: string; profile: Prisma.JsonValue }): ConversationState["context"]["pets"][number] {
  const profile = record(pet.profile);
  const optional = (key: string) => typeof profile[key] === "string" && (profile[key] as string).trim() ? (profile[key] as string).trim() : undefined;
  // This is an explicit allow-list. In particular address, door and phone are
  // intentionally absent even though they may exist in the profile JSON.
  return {
    petId: pet.id,
    name: pet.name,
    species: pet.species,
    color: optional("color"),
    personality: optional("personality"),
    diet: optional("diet"),
    careNotes: optional("careNotes"),
  };
}

/** 需求草稿还缺宠物、且没有待确认的宠物草稿时：按需求里的物种词（喂狗→狗）从已确认宠物里选出照护对象。 */
function bindRequestToConfirmedPets(state: ConversationState): ConversationState["requestDraft"] | undefined {
  const draft = state.requestDraft;
  if (!draft || !draft.missingRequired.includes("petId") || state.petDrafts.some((item) => !item.confirmedPetId)) return undefined;
  const text = draft.sourceSpans.map((span) => span.text).join(" ");
  const word = text.match(/猫|狗|鸟|鱼|兔|仓鼠|龟/)?.[0];
  const species = word ? normalizeSpecies(word) : undefined;
  const same = species ? state.context.pets.filter((pet) => normalizeSpecies(pet.species) === species) : [];
  const targets = (same.length ? same : state.context.pets).slice(0, 6);
  if (!targets.length) return undefined;
  const names = targets.map((pet) => pet.name).join("、");
  const known = { ...draft.known, petId: targets[0].petId, ...(targets.length >= 2 ? { petIds: targets.map((pet) => pet.petId) } : {}) };
  const spans = draft.sourceSpans.filter((span) => span.field !== "petId" && span.field !== "petIds");
  spans.push({ field: "petId", text: names, source: "pet_profile" });
  if (targets.length >= 2) spans.push({ field: "petIds", text: names, source: "pet_profile" });
  return { ...draft, known, sourceSpans: spans, missingRequired: draft.missingRequired.filter((field) => field !== "petId") };
}

function asState(row: { id: string; ownerId: string; revision: number; context: Prisma.JsonValue; petDrafts: Prisma.JsonValue; requestDraft: Prisma.JsonValue | null; orderId: string | null }): ConversationState {
  return conversationStateSchema.parse({
    conversationId: row.id,
    ownerId: row.ownerId,
    revision: row.revision,
    context: row.context,
    petDrafts: row.petDrafts,
    ...(row.requestDraft ? { requestDraft: row.requestDraft } : {}),
    ...(row.orderId ? { orderId: row.orderId } : {}),
  });
}

/**
 * Durable implementation of B2's conversation port. B can depend on this
 * adapter without seeing Prisma models or private profile fields.
 */
export class PrismaConversationDomainServices implements ConversationDomainServices {
  readonly kind = "prisma" as const;
  constructor(private readonly db: Db = defaultPrisma) {}

  /**
   * A conversation is shared across the owner workspace, so its authorized
   * pet context must reflect pets added after the session was first opened.
   * Keep request drafts and revisions intact while refreshing only the public
   * pet fields used by the assistant.
   */
  private async refreshPetContext(state: ConversationState): Promise<ConversationState> {
    const pets = await this.db.pet.findMany({ where: { ownerId: state.ownerId }, select: { id: true, name: true, species: true, profile: true }, orderBy: { createdAt: "asc" }, take: 20 });
    return conversationStateSchema.parse({ ...state, context: { ...state.context, pets: pets.map(petContext) } });
  }

  async createConversation(ownerId: string, orderId?: string): Promise<ConversationState> {
    const [owner, pets] = await Promise.all([
      this.db.user.findUnique({ where: { id: ownerId }, select: { id: true } }),
      this.db.pet.findMany({ where: { ownerId }, select: { id: true, name: true, species: true, profile: true }, orderBy: { createdAt: "asc" }, take: 20 }),
    ]);
    if (!owner) throw new ConversationPersistenceError("FORBIDDEN", "用户不存在");
    if (orderId) {
      const order = await this.db.order.findFirst({ where: { id: orderId, ownerId }, select: { id: true } });
      if (!order) throw new ConversationPersistenceError("FORBIDDEN", "订单不属于当前用户");
    }
    const context = conversationContextSchema.parse({
      referenceTime: new Date().toISOString(),
      pets: pets.map(petContext),
      known: {},
      sourceSpans: [],
    });
    const row = await this.db.agentSession.create({ data: {
      id: `conversation-${randomUUID()}`,
      ownerId,
      orderId: orderId ?? null,
      context: context as unknown as Prisma.InputJsonValue,
      petDrafts: [] as unknown as Prisma.InputJsonValue,
    } });
    return asState(row);
  }

  /**
   * 当前会话 = 最近更新的、没有归档的会话。主人付款后会话归档（phase = ARCHIVED）进入历史，
   * 之后没有进行中的会话，下一个需求会开启新的会话。
   */
  /** 按《会话归档协议》把已完成、已取消、失败或被遗弃的会话归档进历史；返回归档了几个。 */
  async archiveSettledSessions(ownerId: string, now = new Date()): Promise<number> {
    const rows = await this.db.agentSession.findMany({
      where: { ownerId, phase: { not: "ARCHIVED" } },
      select: { id: true, phase: true, createdAt: true, updatedAt: true, petDrafts: true, requestDraft: true, order: { select: { status: true } }, _count: { select: { messages: true } } },
    });
    const ids = rows.filter((row) => classifySession({
      now, phase: row.phase, createdAt: row.createdAt, updatedAt: row.updatedAt, orderStatus: row.order?.status ?? null, messageCount: row._count.messages,
      hasDrafts: (Array.isArray(row.petDrafts) && row.petDrafts.length > 0) || Boolean(row.requestDraft),
    }).archive).map((row) => row.id);
    if (!ids.length) return 0;
    const result = await this.db.agentSession.updateMany({ where: { id: { in: ids }, ownerId }, data: { phase: "ARCHIVED" } });
    return result.count;
  }

  async readLatestConversation(ownerId: string): Promise<ConversationState | null> {
    await this.archiveSettledSessions(ownerId);
    const row = await this.db.agentSession.findFirst({
      where: { ownerId, phase: { not: "ARCHIVED" } },
      orderBy: { updatedAt: "desc" },
    });
    return row ? this.refreshPetContext(asState(row)) : null;
  }

  async getOrCreateConversation(ownerId: string, orderId?: string): Promise<ConversationState> {
    if (orderId) {
      const existing = await this.db.agentSession.findFirst({
        where: { ownerId, orderId },
        orderBy: { updatedAt: "desc" },
      });
      if (existing) return asState(existing);
    } else {
      const latest = await this.readLatestConversation(ownerId);
      if (latest) return latest;
    }
    return this.createConversation(ownerId, orderId);
  }

  async readConversation(conversationId: string, actorId: string): Promise<ConversationState> {
    const row = await this.db.agentSession.findUnique({ where: { id: conversationId } });
    if (!row) throw new ConversationPersistenceError("NOT_FOUND", "会话不存在");
    if (row.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权读取该会话");
    return this.refreshPetContext(asState(row));
  }

  async readConversationHistory(conversationId: string, actorId: string, limit = 100): Promise<ConversationMessage[]> {
    await this.readConversation(conversationId, actorId);
    const rows = await this.db.agentMessage.findMany({ where: { sessionId: conversationId, text: { not: "" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: Math.max(1, Math.min(limit, 200)) });
    return rows.reverse().map((row) => ({ id: row.id, sessionId: row.sessionId, role: row.role as ConversationMessageRole, text: row.text, card: row.card, createdAt: row.createdAt }));
  }

  async appendMessage(input: { sessionId: string; actorId: string; role: ConversationMessageRole; text: string; card?: unknown; clientMessageId?: string }): Promise<ConversationMessage> {
    await this.readConversation(input.sessionId, input.actorId);
    if (!input.text.trim()) throw new ConversationPersistenceError("INVALID_INPUT", "消息不能为空");
    try {
      const row = await this.db.agentMessage.create({ data: {
        sessionId: input.sessionId,
        role: input.role,
        text: input.text,
        card: input.card === undefined ? undefined : input.card as Prisma.InputJsonValue,
        clientMessageId: input.clientMessageId,
      } });
      return { id: row.id, sessionId: row.sessionId, role: row.role as ConversationMessageRole, text: row.text, card: row.card, createdAt: row.createdAt };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && input.clientMessageId) {
        const row = await this.db.agentMessage.findUniqueOrThrow({ where: { sessionId_clientMessageId: { sessionId: input.sessionId, clientMessageId: input.clientMessageId } } });
        if (row.role !== input.role || row.text !== input.text || JSON.stringify(row.card) !== JSON.stringify(input.card ?? null)) {
          throw new ConversationPersistenceError("CONFLICT", "消息幂等键已用于另一条消息");
        }
        return { id: row.id, sessionId: row.sessionId, role: row.role as ConversationMessageRole, text: row.text, card: row.card, createdAt: row.createdAt };
      }
      throw error;
    }
  }

  /** Persist an owner-reviewed update proposal as a message card, never a Pet write. */
  async proposePetProfileUpdate(input: { conversationId: string; petId: string; messageId: string; message: string }, actorId: string, adapter?: LlmAdapter) {
    await this.readConversation(input.conversationId, actorId);
    const pet = await this.db.pet.findFirst({ where: { id: input.petId, ownerId: actorId } });
    if (!pet) throw new ConversationPersistenceError("FORBIDDEN", "无权修改该宠物档案");
    const requestKey = `pet-update-request:${input.messageId}`;
    const responseKey = `pet-update-response:${input.messageId}`;
    const digest = createHash("sha256").update(JSON.stringify([input.petId, input.message])).digest("hex");
    const replay = async () => {
      const [request, response] = await Promise.all([
        this.db.agentMessage.findUnique({ where: { sessionId_clientMessageId: { sessionId: input.conversationId, clientMessageId: requestKey } } }),
        this.db.agentMessage.findUnique({ where: { sessionId_clientMessageId: { sessionId: input.conversationId, clientMessageId: responseKey } } }),
      ]);
      if (!request || !response) return null;
      if (record(request.card).requestDigest !== digest) throw new ConversationPersistenceError("CONFLICT", "消息编号已用于另一条修改请求");
      const saved = record(response.card);
      if (saved.kind !== "PET_PROFILE_UPDATE_RESULT") throw new ConversationPersistenceError("CONFLICT", "档案草稿记录无效");
      const draft = saved.draft ? petProfileUpdateDraftSchema.parse(saved.draft) : null;
      return { draft, reply: response.text, mode: saved.mode === "real" ? "real" as const : "fake" as const,
        ...(typeof saved.fallbackReason === "string" ? { fallbackReason: saved.fallbackReason } : {}) };
    };
    const previous = await replay();
    if (previous) return previous;
    const suggestion = await suggestPetProfileUpdate({ pet, message: input.message, ownerId: actorId, adapter });
    const draft: PetProfileUpdateDraft | null = suggestion.changes ? petProfileUpdateDraftSchema.parse({
      draftId: input.messageId, revision: 1, petId: pet.id, baseUpdatedAt: pet.updatedAt.toISOString(),
      changes: suggestion.changes, mode: suggestion.mode,
      ...(suggestion.fallbackReason ? { fallbackReason: suggestion.fallbackReason } : {}),
    }) : null;
    const reply = draft
      ? `我整理了 ${Object.keys(draft.changes).length} 项档案修改草稿。请核对内容，点击确认后才会保存。`
      : "还没有可确认的档案修改。请明确告诉我想修改哪一项和新内容。";
    try {
      await this.db.$transaction(async (tx) => {
        const session = await tx.agentSession.findUnique({ where: { id: input.conversationId }, select: { ownerId: true } });
        if (!session || session.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权写入该会话");
        const currentPet = await tx.pet.findFirst({ where: { id: pet.id, ownerId: actorId }, select: { updatedAt: true } });
        if (!currentPet || currentPet.updatedAt.getTime() !== pet.updatedAt.getTime()) throw new ConversationPersistenceError("CONFLICT", "档案在生成草稿期间已变化，请重新生成");
        await tx.agentMessage.create({ data: { sessionId: input.conversationId, role: "user", text: suggestion.safeMessage || "[REDACTED_PRIVATE]",
          clientMessageId: requestKey, card: { kind: "PET_PROFILE_UPDATE_REQUEST", petId: pet.id, requestDigest: digest } as Prisma.InputJsonValue } });
        await tx.agentMessage.create({ data: { sessionId: input.conversationId, role: "assistant", text: reply,
          clientMessageId: responseKey, card: { kind: "PET_PROFILE_UPDATE_RESULT", mode: suggestion.mode,
            ...(suggestion.fallbackReason ? { fallbackReason: suggestion.fallbackReason } : {}),
            ...(draft ? { draft } : {}) } as Prisma.InputJsonValue } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const concurrent = await replay();
        if (concurrent) return concurrent;
      }
      throw error;
    }
    return { draft, reply, mode: suggestion.mode, ...(suggestion.fallbackReason ? { fallbackReason: suggestion.fallbackReason } : {}) };
  }

  /** The client supplies only a draft reference; its proposed fields are read from storage. */
  async confirmPetProfileUpdate(input: { conversationId: string; draftId: string; revision: number }, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const key = `pet-update-response:${input.draftId}`;
      await tx.$queryRaw`SELECT "id" FROM "AgentMessage" WHERE "sessionId" = ${input.conversationId} AND "clientMessageId" = ${key} FOR UPDATE`;
      const session = await tx.agentSession.findUnique({ where: { id: input.conversationId }, select: { ownerId: true } });
      if (!session || session.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权确认该会话草稿");
      const message = await tx.agentMessage.findUnique({ where: { sessionId_clientMessageId: { sessionId: input.conversationId, clientMessageId: key } } });
      if (!message || message.role !== "assistant") throw new ConversationPersistenceError("NOT_FOUND", "档案修改草稿不存在");
      const saved = record(message.card);
      if (saved.kind !== "PET_PROFILE_UPDATE_RESULT" || !saved.draft) throw new ConversationPersistenceError("INVALID_INPUT", "没有可确认的档案修改");
      const draft = petProfileUpdateDraftSchema.parse(saved.draft);
      if (draft.draftId !== input.draftId || draft.revision !== input.revision) throw new ConversationPersistenceError("CONFLICT", "档案修改草稿版本已变化");
      if (draft.confirmedAt) return { petId: draft.petId, confirmedAt: draft.confirmedAt, alreadyConfirmed: true };
      const pet = await tx.pet.findFirst({ where: { id: draft.petId, ownerId: actorId } });
      if (!pet) throw new ConversationPersistenceError("FORBIDDEN", "无权修改该宠物档案");
      if (pet.updatedAt.toISOString() !== draft.baseUpdatedAt) throw new ConversationPersistenceError("CONFLICT", "宠物档案已变化，请重新生成修改草稿");
      const { name, species, birthApprox, ...profileChanges } = draft.changes;
      const updated = await tx.pet.updateMany({ where: { id: pet.id, ownerId: actorId, updatedAt: pet.updatedAt }, data: {
        ...(name ? { name } : {}), ...(species ? { species } : {}), ...(birthApprox ? { birthApprox } : {}),
        ...(Object.keys(profileChanges).length ? { profile: { ...record(pet.profile), ...profileChanges } as Prisma.InputJsonValue } : {}),
      } });
      if (updated.count !== 1) throw new ConversationPersistenceError("CONFLICT", "宠物档案已变化，请重新生成修改草稿");
      const confirmedAt = new Date().toISOString();
      const confirmed = petProfileUpdateCardSchema.parse({ kind: "PET_PROFILE_UPDATE", requiresConfirmation: true,
        mode: draft.mode, data: { ...draft, confirmedAt } });
      await tx.agentMessage.update({ where: { id: message.id }, data: { card: { ...saved, draft: confirmed.data } as Prisma.InputJsonValue } });
      return { petId: pet.id, confirmedAt, alreadyConfirmed: false };
    });
  }

  async readRequestForParsing(requestId: string, actorId: string) {
    const request = await this.db.serviceRequest.findUnique({ where: { id: requestId }, select: { id: true, ownerId: true, note: true, district: true, type: true, petId: true, startAt: true, endAt: true } });
    if (!request || request.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权读取该需求");
    const session = await this.db.agentSession.findFirst({ where: { ownerId: actorId, order: { is: { requestId } } }, orderBy: { updatedAt: "desc" } });
    const context = conversationContextSchema.parse({ referenceTime: new Date().toISOString(), known: {
      serviceType: request.type === "home_feeding" ? "PET_HOME_VISIT" : undefined,
      petId: request.petId,
      district: request.district,
      preferredStart: request.startAt.toISOString(),
      ...(request.endAt ? { preferredEnd: request.endAt.toISOString() } : {}),
    }, sourceSpans: [] });
    return { requestId: request.id, orderId: session?.orderId ?? request.id, rawText: request.note ?? "", context };
  }

  async saveParsedRequest(requestId: string, actorId: string, parsed: ParsedRequest, idempotencyKey: string): Promise<{ requestId: string }> {
    const valid = parsedRequestSchema.parse(parsed);
    if (valid.requestId !== requestId) throw new ConversationPersistenceError("CONFLICT", "需求与解析结果不匹配");
    const request = await this.db.serviceRequest.findFirst({ where: { id: requestId, ownerId: actorId }, select: { id: true } });
    if (!request) throw new ConversationPersistenceError("FORBIDDEN", "无权保存该需求");
    await this.db.$transaction(async (tx) => {
      const session = await tx.agentSession.findFirst({ where: { ownerId: actorId, order: { is: { requestId } } }, orderBy: { updatedAt: "desc" } });
      if (session) {
        const existing = await tx.agentMessage.findFirst({ where: { sessionId: session.id, clientMessageId: `__parsed_request__:${idempotencyKey}` }, select: { id: true } });
        if (existing) return;
        await tx.agentMessage.create({ data: { sessionId: session.id, role: "system", text: "", clientMessageId: `__parsed_request__:${idempotencyKey}`, card: valid as unknown as Prisma.InputJsonValue } });
      }
      await tx.serviceRequest.update({ where: { id: requestId }, data: { note: JSON.stringify(valid.known), status: "open" } });
    });
    return { requestId };
  }

  /** Persist a server-issued location reference after the owner confirms it.
   * Raw addresses and coordinates never enter the model conversation. */
  async setServiceLocation(input: { conversationId: string; actorId: string; serviceAddressRef: string; foodLocationRef?: string; district?: string }): Promise<ConversationState> {
    const current = await this.readConversation(input.conversationId, input.actorId);
    const addressId = addressIdFromReference(input.serviceAddressRef);
    if (addressId) {
      const address = await readOwnedServiceAddress(input.actorId, addressId, this.db);
      if (address.district !== input.district) throw new ConversationPersistenceError("INVALID_INPUT", "服务地址所在区域不一致");
    } else if (!input.district || input.serviceAddressRef !== `preset:${input.district}` || !areaCentre(input.district)) {
      throw new ConversationPersistenceError("INVALID_INPUT", "请选择已保存的服务地址");
    }
    if (current.orderId) {
      const order = await this.db.order.findFirst({ where: { id: current.orderId, ownerId: input.actorId }, select: { status: true } });
      if (!order || !["DRAFT", "NEEDS_INFO"].includes(order.status)) throw new ConversationPersistenceError("CONFLICT", "当前方案已生成，服务地址不能直接替换；请重新发起需求");
    }
    // Location confirmation extends earlier pet, time, and budget facts.
    const baseKnown = current.requestDraft?.known ?? current.context.known;
    const known = { ...baseKnown, serviceAddressRef: input.serviceAddressRef,
      ...(input.foodLocationRef ? { foodLocationRef: input.foodLocationRef } : {}),
      ...(input.district ? { district: input.district } : {}) };
    const source = { field: "serviceAddressRef", text: input.serviceAddressRef, source: "owner_message" as const };
    const foodSource = input.foodLocationRef ? [{ field: "foodLocationRef", text: input.foodLocationRef, source: "owner_message" as const }] : [];
    const context = conversationContextSchema.parse({ ...current.context, known: { ...current.context.known, ...known }, serviceAddressRef: input.serviceAddressRef,
      sourceSpans: [...current.context.sourceSpans.filter((span) => span.field !== "serviceAddressRef" && span.field !== "foodLocationRef"), source, ...foodSource] });
    const requestDraft = current.requestDraft ? {
      ...current.requestDraft,
      known,
      missingRequired: current.requestDraft.missingRequired.filter((field) => (known as Record<string, unknown>)[field] === undefined),
      sourceSpans: [...current.requestDraft.sourceSpans.filter((span) => span.field !== "serviceAddressRef" && span.field !== "foodLocationRef"), source, ...foodSource],
    } : undefined;
    const next = conversationStateSchema.parse({ ...current, revision: current.revision + 1, context, ...(requestDraft ? { requestDraft } : {}) });
    await this.saveConversation(next, input.actorId, current.revision, `service-location:${input.conversationId}:${input.serviceAddressRef}`,
      undefined);
    return next;
  }

  async saveConversation(state: ConversationState, actorId: string, expectedRevision: number, idempotencyKey: string, parsedRequest?: ParsedRequest): Promise<void> {
    const valid = conversationStateSchema.parse(state);
    if (valid.conversationId !== state.conversationId || valid.ownerId !== actorId || valid.revision !== expectedRevision + 1) {
      throw new ConversationPersistenceError("CONFLICT", "会话版本已变化");
    }
    const current = await this.db.agentSession.findUnique({ where: { id: state.conversationId }, select: { ownerId: true, revision: true } });
    if (!current) throw new ConversationPersistenceError("NOT_FOUND", "会话不存在");
    if (current.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权写入该会话");
    if (valid.orderId && !(await this.db.order.findFirst({ where: { id: valid.orderId, ownerId: actorId }, select: { id: true } }))) {
      throw new ConversationPersistenceError("FORBIDDEN", "无权绑定该订单");
    }
    // The idempotency key is represented by a deterministic message marker. It
    // is kept in the same transaction as the state update, so retries never
    // partially save a request draft.
    const marker = `__state_write__:${createHash("sha256").update(idempotencyKey).digest("hex")}`;
    await this.db.$transaction(async (tx) => {
      const replay = await tx.agentMessage.findFirst({ where: { sessionId: state.conversationId, clientMessageId: marker }, select: { id: true } });
      if (replay) return;
      const updated = await tx.agentSession.updateMany({ where: { id: state.conversationId, ownerId: actorId, revision: expectedRevision }, data: {
        revision: valid.revision,
        context: valid.context as unknown as Prisma.InputJsonValue,
        petDrafts: valid.petDrafts as unknown as Prisma.InputJsonValue,
        requestDraft: valid.requestDraft ? valid.requestDraft as unknown as Prisma.InputJsonValue : Prisma.JsonNull,
        // Omitted means this turn did not change the order binding. A stale
        // pre-order dialogue snapshot must never detach an existing order.
        ...(valid.orderId ? { orderId: valid.orderId } : {}),
      } });
      if (updated.count !== 1) throw new ConversationPersistenceError("CONFLICT", "会话版本已变化");
      if (parsedRequest) {
        const parsed = parsedRequestSchema.parse(parsedRequest);
        if (!valid.requestId || parsed.requestId !== valid.requestId) throw new ConversationPersistenceError("CONFLICT", "需求与会话不匹配");
        const request = await tx.serviceRequest.findFirst({ where: { id: parsed.requestId, ownerId: actorId }, select: { id: true } });
        if (request) await tx.serviceRequest.update({ where: { id: request.id }, data: { note: JSON.stringify(parsed.known), status: "open" } });
      }
      await tx.agentMessage.create({ data: { sessionId: state.conversationId, role: "system", text: "", clientMessageId: marker } });
    });
  }

  async confirmPetDraft(input: { conversationId: string; draftId: string; draftRevision: number }, actorId: string, _idempotencyKey: string): Promise<{ petId: string }> {
    void _idempotencyKey;
    return this.db.$transaction(async (tx) => {
      // Serialize confirmations for one session. Without the row lock two
      // concurrent requests could both observe an unconfirmed card and create
      // duplicate pets before either updates the JSON snapshot.
      await tx.$queryRaw`SELECT "id" FROM "AgentSession" WHERE "id" = ${input.conversationId} FOR UPDATE`;
      const row = await tx.agentSession.findUnique({ where: { id: input.conversationId } });
      if (!row) throw new ConversationPersistenceError("NOT_FOUND", "会话不存在");
      if (row.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权确认该草稿");
      const state = asState(row);
      const draft = state.petDrafts.find((item) => item.draftId === input.draftId);
      if (!draft || draft.revision !== input.draftRevision || !normalizeSpecies(draft.fields.species)) throw new ConversationPersistenceError("INVALID_INPUT", "宠物草稿尚未达到确认条件");
      if (draft.confirmedPetId) return { petId: draft.confirmedPetId };
      const species = normalizeSpecies(draft.fields.species)!;
      // 名字不是必填项：没取名时按“毛色+种类”自动称呼（如“黑色狗”），重名加序号，保证任务标题能区分每只宠物
      if (!draft.fields.name?.trim()) {
        const base = draft.fields.color?.trim() ? `${draft.fields.color.trim()}${species}` : `${species}宝宝`;
        const same = await tx.pet.count({ where: { ownerId: actorId, name: { startsWith: base } } });
        draft.fields.name = same ? `${base}${same + 1}` : base;
      }
      const slug = `${draft.fields.name}-${randomUUID().slice(0, 8)}`;
      const pet = await tx.pet.create({ data: { ownerId: actorId, slug, name: draft.fields.name, species, birthApprox: draft.fields.birthApprox ?? null,
        profile: petProfileFieldsSchema.parse(draft.fields) as unknown as Prisma.InputJsonValue,
        publicPrefs: { isPublic: false } as Prisma.InputJsonValue,
      } });
      draft.confirmedPetId = pet.id;
      // Keep the contract's bounded context while ensuring the newly confirmed
      // pet is available to the next request turn.
      state.context.pets = [...state.context.pets, { petId: pet.id, name: pet.name, species: pet.species, color: draft.fields.color, personality: draft.fields.personality, diet: draft.fields.diet, careNotes: draft.fields.careNotes }].slice(-20);
      // 先发了需求、后确认宠物：宠物都确认完后，把需求自动绑定到对应宠物（只说“喂狗”就是全部的狗），不用主人再发一次需求
      const bound = bindRequestToConfirmedPets(state);
      await tx.agentSession.update({ where: { id: row.id }, data: { revision: row.revision + 1, context: state.context as unknown as Prisma.InputJsonValue, petDrafts: state.petDrafts as unknown as Prisma.InputJsonValue,
        ...(bound ? { requestDraft: bound as unknown as Prisma.InputJsonValue } : {}) } });
      return { petId: pet.id };
    });
  }
}

