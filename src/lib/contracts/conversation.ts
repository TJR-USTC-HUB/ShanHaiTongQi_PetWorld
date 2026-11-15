import { z } from "zod";
import { agentPetContextSchema, requestKnownFieldsSchema } from "./agent";
import type { OrderDomainServices, ParsedRequest } from "./index";

const id = z.string().min(1).max(200);
const text = z.string().min(1).max(4000);
export const conversationSourceSchema = z.object({
  field: id, text, source: z.enum(["owner_message", "pet_profile", "provider_offer"]),
}).strict();
export const petProfileFieldsSchema = z.object({
  name: text.optional(), species: text.optional(), color: text.optional(), birthApprox: text.optional(),
  personality: text.optional(), diet: text.optional(), taboos: text.optional(), healthNotes: text.optional(), careNotes: text.optional(),
}).strict();
export type PetProfileFields = z.infer<typeof petProfileFieldsSchema>;
/** A saved pet is changed only after its owner confirms this server-stored card. */
export const petProfileUpdateChangesSchema = petProfileFieldsSchema.superRefine((fields, ctx) => {
  const limits: Partial<Record<keyof PetProfileFields, number>> = { name: 40, species: 30, birthApprox: 30 };
  for (const [field, max] of Object.entries(limits)) {
    const value = fields[field as keyof PetProfileFields];
    if (value && value.length > max) ctx.addIssue({ code: "custom", path: [field], message: `${field} 过长` });
  }
}).refine(
  (fields) => Object.values(fields).some((value) => typeof value === "string" && value.trim()),
  "至少需要一项档案修改",
);
export const petProfileUpdateDraftSchema = z.object({
  draftId: id, revision: z.number().int().positive(), petId: id,
  baseUpdatedAt: z.string().datetime({ offset: true }),
  changes: petProfileUpdateChangesSchema,
  mode: z.enum(["fake", "real"]), fallbackReason: id.optional(),
  confirmedAt: z.string().datetime({ offset: true }).optional(),
}).strict();
export type PetProfileUpdateDraft = z.infer<typeof petProfileUpdateDraftSchema>;
export const petProfileUpdateCardSchema = z.object({
  kind: z.literal("PET_PROFILE_UPDATE"), requiresConfirmation: z.literal(true),
  mode: z.enum(["fake", "real"]), data: petProfileUpdateDraftSchema,
}).strict();
export type PetProfileUpdateCard = z.infer<typeof petProfileUpdateCardSchema>;
export const conversationKnownSchema = requestKnownFieldsSchema.extend({ serviceAddressRef: id.optional() });
export const conversationExtractionSchema = z.object({
  pets: z.array(z.object({ fields: petProfileFieldsSchema, sourceSpans: z.array(conversationSourceSchema) }).strict()).max(20),
  request: z.object({ known: conversationKnownSchema, sourceSpans: z.array(conversationSourceSchema) }).strict(),
  unsupportedService: z.boolean(),
}).strict();
export type ConversationExtraction = z.infer<typeof conversationExtractionSchema>;
export const conversationContextSchema = z.object({
  referenceTime: z.string().datetime({ offset: true }),
  pets: z.array(agentPetContextSchema).max(20).default([]),
  known: conversationKnownSchema.default({}),
  sourceSpans: z.array(conversationSourceSchema).default([]),
  providerOffer: z.object({ budgetCents: z.number().int().nonnegative(), sourceText: text }).strict().optional(),
  serviceAddressRef: id.optional(),
  activePet: z.object({ fields: petProfileFieldsSchema, sourceSpans: z.array(conversationSourceSchema), askedField: petProfileFieldsSchema.keyof().optional() }).strict().optional(),
}).strict();
export type ConversationContext = z.infer<typeof conversationContextSchema>;
export const extractionResultSchema = conversationExtractionSchema.extend({
  mode: z.enum(["fake", "real"]), fallbackReason: id.optional(),
});
export type ExtractionResult = z.infer<typeof extractionResultSchema>;

export const petConversationDraftSchema = z.object({
  draftId: id, revision: z.number().int().positive(), fields: petProfileFieldsSchema,
  sourceSpans: z.array(conversationSourceSchema), missingFields: z.array(id),
  confirmedPetId: id.optional(),
}).strict();
export type PetConversationDraft = z.infer<typeof petConversationDraftSchema>;
export const requestConversationDraftSchema = z.object({
  draftId: id, requestId: id.optional(), known: conversationKnownSchema,
  missingRequired: z.array(id), ownerQuestions: z.array(text).max(1), sourceSpans: z.array(conversationSourceSchema),
}).strict();
export type RequestConversationDraft = z.infer<typeof requestConversationDraftSchema>;
export const conversationStateSchema = z.object({
  conversationId: id, ownerId: id, revision: z.number().int().nonnegative(),
  context: conversationContextSchema,
  petDrafts: z.array(petConversationDraftSchema), requestDraft: requestConversationDraftSchema.optional(),
  requestId: id.optional(), orderId: id.optional(),
  activePetDraftId: id.optional(),
}).strict();
export type ConversationState = z.infer<typeof conversationStateSchema>;

const cardBase = z.object({ id, mode: z.enum(["fake", "real"]) });
export const conversationCardSchema = z.discriminatedUnion("kind", [
  cardBase.extend({ kind: z.literal("PET_PROFILE_CONFIRM"), requiresConfirmation: z.literal(true), data: petConversationDraftSchema }).strict(),
  cardBase.extend({ kind: z.literal("REQUEST_CONFIRM"), requiresConfirmation: z.literal(true), data: requestConversationDraftSchema }).strict(),
]);
export type ConversationCard = z.infer<typeof conversationCardSchema>;
export const conversationResponseSchema = z.object({
  conversationId: id, revision: z.number().int().nonnegative(), mode: z.enum(["fake", "real"]),
  replyMode: z.enum(["fake", "real"]), replyFallbackReason: id.optional(),
  text, cards: z.array(conversationCardSchema), question: text.optional(),
  unsupportedService: z.boolean(), fallbackReason: id.optional(),
  /** 当前追问的快捷选项：点选即可回答，不用打字。 */
  quickReplies: z.object({
    subject: z.string().max(40).optional(),
    target: z.string().min(1).max(60), kind: z.enum(["choice", "address"]),
    items: z.array(z.object({ label: z.string().min(1).max(40), value: z.string().min(1).max(200) }).strict()).max(8),
    other: z.object({ label: z.string().max(30), input: z.enum(["text", "datetime", "number"]), placeholder: z.string().max(60).optional(), prefix: z.string().max(20).optional(), suffix: z.string().max(20).optional() }).strict().optional(),
  }).strict().optional(),
}).strict();
export type ConversationResponse = z.infer<typeof conversationResponseSchema>;
export type ConversationStreamEvent =
  | { type: "status"; message: string }
  | { type: "text"; delta: string }
  | { type: "card"; card: ConversationCard }
  | { type: "done"; response: ConversationResponse }
  | { type: "error"; code: string };

/** A owns persistence and authenticated ownership. B never accesses the underlying tables. */
export interface ConversationDomainServices extends Pick<OrderDomainServices, "saveParsedRequest"> {
  readRequestForParsing(requestId: string, actorId: string): Promise<{ requestId: string; orderId: string; rawText: string; context: ConversationContext }>;
  /** Returns the owner's latest unified conversation, or null when none exists. */
  readLatestConversation(ownerId: string): Promise<ConversationState | null>;
  /** Reopens the owner's unified conversation, creating one only when none exists. */
  getOrCreateConversation(ownerId: string, orderId?: string): Promise<ConversationState>;
  readConversation(conversationId: string, actorId: string): Promise<ConversationState>;
  /** Owner-authorized recent messages, oldest to newest within the requested window. */
  readConversationHistory(conversationId: string, actorId: string, limit?: number): Promise<Array<{ role: "user" | "assistant" | "system"; text: string }>>;
  /** Atomically compare revision and save state plus its optional bound request draft. Never partially commit. */
  saveConversation(state: ConversationState, actorId: string, expectedRevision: number, idempotencyKey: string, parsedRequest?: ParsedRequest): Promise<void>;
  /** Must atomically verify the stored draft/version and create only that one pet, idempotently. */
  confirmPetDraft(input: { conversationId: string; draftId: string; draftRevision: number }, actorId: string, idempotencyKey: string): Promise<{ petId: string }>;
}
