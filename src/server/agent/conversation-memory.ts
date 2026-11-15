import { createHash, randomUUID } from "node:crypto";
import { normalizeSpecies } from "@/lib/contracts/service-type";
import { conversationStateSchema, conversationContextSchema, petProfileFieldsSchema, parsedRequestSchema, type ConversationContext, type ConversationDomainServices, type ConversationState, type ParsedRequest, type PetProfileFields } from "@/lib/contracts";

type MemoryRequest = { requestId: string; orderId: string; ownerId: string; rawText: string; context: ConversationContext };

/** Development/test implementation only. A supplies durable, transactional domain services. */
export class MemoryConversationDomainServices implements ConversationDomainServices {
  readonly kind = "memory-fake";
  readonly createdPets = new Map<string, { ownerId: string; fields: PetProfileFields }>();
  readonly parsedRequests = new Map<string, ParsedRequest>();
  private readonly conversations = new Map<string, ConversationState>();
  private readonly writes = new Map<string, { digest: string; value?: unknown }>();
  private readonly requestInputs = new Map<string, MemoryRequest>();
  private readonly histories = new Map<string, Array<{ role: "user" | "assistant" | "system"; text: string }>>();
  constructor(states: ConversationState[], requests: MemoryRequest[] = []) {
    for (const state of states) this.conversations.set(state.conversationId, structuredClone(conversationStateSchema.parse(state)));
    for (const request of requests) this.requestInputs.set(request.requestId, structuredClone(request));
  }
  private owned(conversationId: string, actorId: string): ConversationState {
    const state = this.conversations.get(conversationId);
    if (!state || state.ownerId !== actorId) throw new Error("CONVERSATION_FORBIDDEN");
    return state;
  }
  async readConversation(conversationId: string, actorId: string): Promise<ConversationState> { return structuredClone(this.owned(conversationId, actorId)); }
  async readConversationHistory(conversationId: string, actorId: string, limit = 100) {
    this.owned(conversationId, actorId);
    return structuredClone((this.histories.get(conversationId) ?? []).slice(-Math.max(1, Math.min(limit, 200))));
  }
  /** Seeds prior owner-visible turns for a deterministic reply test. */
  setConversationHistory(conversationId: string, actorId: string, messages: Array<{ role: "user" | "assistant" | "system"; text: string }>) {
    this.owned(conversationId, actorId);
    this.histories.set(conversationId, structuredClone(messages));
  }
  private createConversation(ownerId: string, orderId?: string): ConversationState {
    const state = conversationStateSchema.parse({
      conversationId: `conversation-${randomUUID()}`,
      ownerId,
      revision: 0,
      context: conversationContextSchema.parse({ referenceTime: new Date().toISOString(), pets: [], known: {}, sourceSpans: [] }),
      petDrafts: [],
      ...(orderId ? { orderId } : {}),
    });
    this.conversations.set(state.conversationId, state);
    return structuredClone(state);
  }
  async readLatestConversation(ownerId: string): Promise<ConversationState | null> {
    const owned = [...this.conversations.values()].filter((state) => state.ownerId === ownerId);
    const unbound = owned.filter((state) => !state.orderId);
    const candidate = (unbound.length ? unbound : owned).at(-1);
    return candidate ? structuredClone(candidate) : null;
  }
  async getOrCreateConversation(ownerId: string, orderId?: string): Promise<ConversationState> {
    const existing = orderId
      ? [...this.conversations.values()].find((state) => state.ownerId === ownerId && state.orderId === orderId)
      : await this.readLatestConversation(ownerId);
    if (existing) return structuredClone(existing);
    return this.createConversation(ownerId, orderId);
  }
  async readRequestForParsing(requestId: string, actorId: string) {
    const request = this.requestInputs.get(requestId);
    if (!request || request.ownerId !== actorId) throw new Error("REQUEST_FORBIDDEN");
    const parsed = this.parsedRequests.get(requestId);
    return structuredClone({ requestId, orderId: request.orderId, rawText: request.rawText, context: conversationContextSchema.parse({ ...request.context,
      ...(parsed ? { known: parsed.known, sourceSpans: parsed.sourceSpans } : {}),
    }) });
  }
  /** Simulates A receiving a fresh authenticated owner message, never called by the model. */
  setRequestMessage(requestId: string, actorId: string, rawText: string) {
    const request = this.requestInputs.get(requestId);
    if (!request || request.ownerId !== actorId) throw new Error("REQUEST_FORBIDDEN");
    request.rawText = rawText;
  }
  private replay(key: string, input: unknown) {
    const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const existing = this.writes.get(key);
    if (existing && existing.digest !== digest) throw new Error("CONVERSATION_IDEMPOTENCY_CONFLICT");
    return { digest, existing };
  }
  async saveConversation(state: ConversationState, actorId: string, expectedRevision: number, idempotencyKey: string, parsedRequest?: ParsedRequest) {
    const current = this.owned(state.conversationId, actorId);
    const replay = this.replay(idempotencyKey, { state, actorId, expectedRevision, parsedRequest });
    if (replay.existing) return;
    if (state.ownerId !== actorId || current.revision !== expectedRevision || state.revision !== expectedRevision + 1) throw new Error("CONVERSATION_REVISION_CONFLICT");
    const validState = conversationStateSchema.parse(state);
    const validRequest = parsedRequest ? parsedRequestSchema.parse(parsedRequest) : undefined;
    if (validRequest && (!current.requestId || validRequest.requestId !== current.requestId || state.requestId !== current.requestId)) throw new Error("REQUEST_SCOPE_MISMATCH");
    // Synchronous validation and mutation emulate A's required all-or-nothing transaction.
    if (validRequest) this.parsedRequests.set(validRequest.requestId, structuredClone(validRequest));
    this.conversations.set(state.conversationId, structuredClone(validState));
    this.writes.set(idempotencyKey, { digest: replay.digest });
  }
  async confirmPetDraft(input: { conversationId: string; draftId: string; draftRevision: number }, actorId: string, idempotencyKey: string): Promise<{ petId: string }> {
    const state = structuredClone(this.owned(input.conversationId, actorId));
    const replay = this.replay(idempotencyKey, { input, actorId });
    if (replay.existing) return replay.existing.value as { petId: string };
    const draft = state.petDrafts.find((item) => item.draftId === input.draftId);
    if (!draft || draft.revision !== input.draftRevision || !draft.fields.name || !normalizeSpecies(draft.fields.species)) throw new Error("PET_DRAFT_NOT_CONFIRMABLE");
    if (draft.confirmedPetId) return { petId: draft.confirmedPetId };
    const petId = `pet-${randomUUID()}`;
    this.createdPets.set(petId, { ownerId: actorId, fields: petProfileFieldsSchema.parse(draft.fields) });
    draft.confirmedPetId = petId;
    state.context.pets.push({ petId, name: draft.fields.name, species: normalizeSpecies(draft.fields.species)!, color: draft.fields.color,
      personality: draft.fields.personality, diet: draft.fields.diet, careNotes: draft.fields.careNotes,
    });
    state.revision++;
    this.conversations.set(state.conversationId, structuredClone(state));
    const value = { petId };
    this.writes.set(idempotencyKey, { digest: replay.digest, value });
    return value;
  }
  async saveParsedRequest(requestId: string, actorId: string, parsed: ParsedRequest, idempotencyKey: string): Promise<{ requestId: string }> {
    if (this.requestInputs.get(requestId)?.ownerId !== actorId && ![...this.conversations.values()].some((state) => state.ownerId === actorId && state.requestId === requestId)) throw new Error("REQUEST_FORBIDDEN");
    const replay = this.replay(idempotencyKey, { requestId, actorId, parsed });
    if (parsed.requestId !== requestId) throw new Error("REQUEST_SCOPE_MISMATCH");
    if (!replay.existing) { this.parsedRequests.set(requestId, structuredClone(parsedRequestSchema.parse(parsed))); this.writes.set(idempotencyKey, { digest: replay.digest }); }
    return { requestId };
  }
}
