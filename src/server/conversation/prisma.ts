import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  conversationContextSchema,
  conversationStateSchema,
  parsedRequestSchema,
  petProfileFieldsSchema,
  type ConversationDomainServices,
  type ConversationState,
  type ParsedRequest,
} from "@/lib/contracts";
import { prisma as defaultPrisma } from "@/server/db";
import { addressIdFromReference, readOwnedServiceAddress, districtCentres } from "@/server/addresses";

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
   * Conversations are owner-scoped. The assistant page must reopen the same
   * owner conversation instead of creating one for each pet or each mount.
   * Prefer an unbound conversation because order-bound sessions are retained
   * for the order timeline; fall back to the most recently updated session
   * when an owner has no unbound session yet.
   */
  async readLatestConversation(ownerId: string): Promise<ConversationState | null> {
    const row = await this.db.agentSession.findFirst({
      where: { ownerId, orderId: null },
      orderBy: { updatedAt: "desc" },
    }) ?? await this.db.agentSession.findFirst({
      where: { ownerId },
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

  async readRequestForParsing(requestId: string, actorId: string) {
    const request = await this.db.serviceRequest.findUnique({ where: { id: requestId }, select: { id: true, ownerId: true, note: true, district: true, type: true, petId: true, startAt: true, endAt: true } });
    if (!request || request.ownerId !== actorId) throw new ConversationPersistenceError("FORBIDDEN", "无权读取该需求");
    const session = await this.db.agentSession.findFirst({ where: { ownerId: actorId, order: { is: { requestId } } }, orderBy: { updatedAt: "desc" } });
    const context = conversationContextSchema.parse({ referenceTime: new Date().toISOString(), known: {
      serviceType: request.type === "home_feeding" ? "CAT_HOME_VISIT" : undefined,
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
    } else if (!input.district || input.serviceAddressRef !== `preset:${input.district}` || !Object.hasOwn(districtCentres, input.district)) {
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
      if (!draft || draft.revision !== input.draftRevision || !draft.fields.name || !["猫", "猫咪"].includes(draft.fields.species ?? "")) throw new ConversationPersistenceError("INVALID_INPUT", "宠物草稿尚未达到确认条件");
      if (draft.confirmedPetId) return { petId: draft.confirmedPetId };
      const slug = `${draft.fields.name}-${randomUUID().slice(0, 8)}`;
      const species = draft.fields.species!;
      const pet = await tx.pet.create({ data: { ownerId: actorId, slug, name: draft.fields.name, species, birthApprox: draft.fields.birthApprox ?? null,
        profile: petProfileFieldsSchema.parse(draft.fields) as unknown as Prisma.InputJsonValue,
        publicPrefs: { isPublic: false } as Prisma.InputJsonValue,
      } });
      draft.confirmedPetId = pet.id;
      // Keep the contract's bounded context while ensuring the newly confirmed
      // pet is available to the next request turn.
      state.context.pets = [...state.context.pets, { petId: pet.id, name: pet.name, species: pet.species, color: draft.fields.color, personality: draft.fields.personality, diet: draft.fields.diet, careNotes: draft.fields.careNotes }].slice(-20);
      await tx.agentSession.update({ where: { id: row.id }, data: { revision: row.revision + 1, context: state.context as unknown as Prisma.InputJsonValue, petDrafts: state.petDrafts as unknown as Prisma.InputJsonValue } });
      return { petId: pet.id };
    });
  }
}

