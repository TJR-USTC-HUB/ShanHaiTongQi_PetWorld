import { z } from "zod";
import { capabilityCheckSchema } from "./capabilities";
import { serviceTypeSchema } from "./service-type";

const id = z.string().min(1).max(200);
const text = z.string().min(1).max(10_000);
const version = z.number().int().positive();
const ids = z.array(id).max(100);

export const orderStatusSchema = z.enum(["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED", "CANCELLED"]);
export const issueStatusSchema = z.enum(["OPEN", "WAITING_RESUBMISSION", "RECHECKING", "HUMAN_REVIEW", "RESOLVED", "UNRESOLVED"]);
export const fulfillmentStateSchema = z.enum(["SELF_REPORTED", "EVIDENCE_SUPPORTED", "INSUFFICIENT", "INCONSISTENT", "HUMAN_REVIEW", "HUMAN_CONFIRMED"]);
export const evidenceSourceStateSchema = z.enum(["CAPTURE_FLOW_BOUND", "SYSTEM_CAMERA", "SUPPLEMENTAL_UPLOAD", "SOURCE_UNVERIFIED", "SOURCE_FLAGGED"]);
export const evidenceRoleSchema = z.enum(["BEFORE", "AFTER", "SINGLE"]);
export const exceptionTypeSchema = z.enum(["MISSING_EVIDENCE", "DUPLICATE_MEDIA", "LOCATION_CONFLICT", "TIME_CONFLICT", "PET_SAFETY_CONCERN"]);

/** Only the authenticated backend supplies actorId; it is never a model tool argument. */
export const agentEventSchema = z.object({
  eventId: id,
  orderId: id,
  traceId: id,
  actorId: id,
  type: z.enum(["REQUEST_CREATED", "REQUEST_COMPLETED", "CONTRACT_APPROVED", "PROVIDER_ACCEPTED", "PROVIDER_DEPARTED", "CHECKIN_SUBMITTED", "EVIDENCE_SUBMITTED", "RESUBMISSION_RECEIVED", "CHECKOUT_SUBMITTED", "REPORT_ACCEPTED"]),
}).strict();
export type AgentEvent = z.infer<typeof agentEventSchema>;
/** Implemented by A's authenticated domain layer; missing authorization fails closed. */
export type AgentReferenceAuthorizer = (input: {
  kind: "request" | "report";
  id: string;
  orderId: string;
  actorId: string;
}) => Promise<boolean>;

export const orderContextSchema = z.object({
  orderId: id,
  source: z.enum(["MERCHANT_OWNED", "PLATFORM_MATCHED"]),
  ownerId: id,
  petId: id,
  providerId: id.optional(),
  sitterId: id.optional(),
  status: orderStatusSchema,
  district: text.optional(),
  serviceType: serviceTypeSchema.optional(),
  contractVersion: version.optional(),
}).strict();

export const taskContextSchema = z.object({
  taskId: id,
  orderId: id,
  visitId: id,
  code: id,
  status: z.enum(["PENDING", "IN_PROGRESS", "SUBMITTED"]),
  contractVersion: version,
  requiredEvidence: z.array(evidenceRoleSchema),
}).strict();

export const evidenceMetadataSchema = z.object({
  evidenceId: id,
  orderId: id,
  visitId: id,
  taskId: id,
  uploaderId: id,
  role: evidenceRoleSchema,
  sourceState: evidenceSourceStateSchema,
  sha256: z.string().regex(/^[a-f\d]{64}$/i),
  receivedAt: z.string().datetime({ offset: true }),
}).strict();

export const issueContextSchema = z.object({
  issueId: id,
  orderId: id,
  taskId: id.optional(),
  type: exceptionTypeSchema,
  status: issueStatusSchema,
  reason: text,
}).strict();

/** An allowlist, not a serialized Pet profile. Values still require server-side redaction. */
export const agentPetContextSchema = z.object({
  petId: id,
  name: text,
  species: text,
  color: text.optional(),
  personality: text.optional(),
  diet: text.optional(),
  careNotes: text.optional(),
}).strict();

export const authorizedAgentContextSchema = z.object({
  order: orderContextSchema,
  pets: z.array(agentPetContextSchema).max(20).optional(),
  tasks: z.array(taskContextSchema).max(100).optional(),
  evidences: z.array(evidenceMetadataSchema).max(100).optional(),
  issues: z.array(issueContextSchema).max(100).optional(),
}).strict().superRefine((context, ctx) => {
  for (const collection of ["tasks", "evidences", "issues"] as const) {
    context[collection]?.forEach((item, index) => {
      if (item.orderId !== context.order.orderId) {
        ctx.addIssue({ code: "custom", path: [collection, index, "orderId"], message: "Context reference belongs to another order" });
      }
    });
  }
});
export type AuthorizedAgentContext = z.infer<typeof authorizedAgentContextSchema>;

export const requestKnownFieldsSchema = z.object({
  serviceType: serviceTypeSchema.optional(),
  petId: id.optional(),
  /** 洗护美容的服务项目（洗澡/美容造型/剪毛/剪指甲/梳毛）。 */
  serviceItems: z.array(z.string().trim().min(1).max(12)).min(1).max(5).optional(),
  /** 本次照护的全部宠物（含 petId 指向的主宠物）；一次发布、一份规划，每只宠物一组任务。 */
  petIds: z.array(id).min(2).max(6).optional(),
  preferredStart: z.string().datetime({ offset: true }).optional(),
  preferredEnd: z.string().datetime({ offset: true }).optional(),
  district: text.optional(),
  serviceAddressRef: id.optional(),
  /** Opaque server-issued reference for where the owner keeps the agreed food. */
  foodLocationRef: id.optional(),
  durationMinutes: z.number().int().positive().optional(),
  budgetCents: z.number().int().nonnegative().optional(),
  feedingAmountG: z.number().positive().optional(),
  specialRequirements: z.array(text).optional(),
}).strict();

export const parsedRequestSchema = z.object({
  requestId: id,
  known: requestKnownFieldsSchema,
  missingRequired: z.array(id),
  ownerQuestions: z.array(text),
  sourceSpans: z.array(z.object({
    field: id,
    text,
    source: z.enum(["owner_message", "pet_profile", "provider_offer", "USER_MESSAGE"]),
  }).strict()),
}).strict();

const sourceRefSchema = z.object({
  kind: z.enum(["pet_profile", "request", "general_guidance"]),
  path: id.optional(),
  recordId: id.optional(),
  displayLabel: text.optional(),
}).strict();
export const contractSourceSchema = z.object({
  kind: z.enum(["pet_profile", "request", "provider_offer", "service_history", "general_guidance"]),
  recordId: id.optional(), field: id, text,
}).strict();
export type ContractSource = z.infer<typeof contractSourceSchema>;
export const contractEvidenceSchema = z.enum(["LOCATION_EVENT", "IN_APP_IMAGE", "FEED_AMOUNT_TEXT", "BEFORE_IMAGE", "AFTER_IMAGE", "OBSERVATION_TEXT", "WALK_TRACK_DATA", "CHECKOUT_EVENT", "FINAL_CHECKLIST"]);
export type ContractEvidence = z.infer<typeof contractEvidenceSchema>;
export const contractInstructionSchema = z.object({ id, text, sources: z.array(contractSourceSchema).min(1) }).strict();
export const contractConflictSchema = z.object({ code: id, fields: z.array(id).min(1), question: text, sources: z.array(contractSourceSchema) }).strict();
export const contractQuestionSchema = z.object({
  id, prompt: text, kind: z.enum(["number", "choice", "text"]), options: z.array(text).optional(),
  expectedAnswer: z.union([z.number().finite(), text]).optional(), expectedSource: contractSourceSchema.optional(),
}).strict();
export const contractTaskSchema = z.object({
  code: id,
  title: text,
  instruction: text,
  requiredEvidence: z.array(evidenceRoleSchema),
  verificationQuestions: z.array(contractQuestionSchema).max(2).optional(),
  sourceRef: sourceRefSchema.optional(),
  required: z.boolean().optional(),
  evidenceRequirements: z.array(contractEvidenceSchema).optional(),
  sources: z.array(contractSourceSchema).optional(),
  /** Deterministic checks selected from the shared capability registry. */
  checks: z.array(capabilityCheckSchema).max(20).optional(),
  /** 多只宠物的订单：这条任务针对哪一只（同一代码的任务每只宠物一条）。单只宠物时为空。 */
  subject: z.object({ petId: id, name: text }).strict().optional(),
}).strict();

export const careContractDraftObjectSchema = z.object({
  orderId: id,
  version,
  schemaVersion: id,
  tasks: z.array(contractTaskSchema).min(1).max(50),
  contentHash: z.string().regex(/^[a-f\d]{64}$/i),
  serviceType: serviceTypeSchema.optional(), petId: id.optional(),
  /** 多只宠物时的清单与每只的个性化要点（展示用）。 */
  pets: z.array(z.object({ petId: id, name: text, species: text.optional(), highlights: z.array(text).max(4).optional(), details: z.array(text).max(8).optional() }).strict()).max(6).optional(),
  visitWindow: z.object({ start: z.string().datetime({ offset: true }).optional(), end: z.string().datetime({ offset: true }).optional() }).strict().optional(),
  durationMinutes: z.number().int().positive().optional(),
  pricing: z.object({ budgetCents: z.number().int().nonnegative().optional(), offeredPriceCents: z.number().int().nonnegative().optional(), state: z.literal("SIMULATED") }).strict().optional(),
  cancellationTerms: text.optional(),
  specialInstructions: z.array(contractInstructionSchema).optional(),
  prohibitions: z.array(contractInstructionSchema).optional(),
  commercialTerms: z.object({ ownerCancellationTerms: text.optional(), providerCancellationTerms: text.optional(), providerPricingTerms: text.optional() }).strict().optional(),
  conflicts: z.array(contractConflictSchema).optional(),
  omittedTasks: z.array(z.object({ code: id, sources: z.array(contractSourceSchema).min(1) }).strict()).optional(),
  approval: z.object({ state: z.literal("PENDING_OWNER"), approvedBy: z.null(), approvedAt: z.null() }).strict().optional(),
}).strict();
export const careContractDraftSchema = careContractDraftObjectSchema.superRefine((contract, ctx) => {
  if (contract.tasks.reduce((sum, task) => sum + (task.verificationQuestions?.length ?? 0), 0) > 2) {
    ctx.addIssue({ code: "custom", path: ["tasks"], message: "At most two verification questions are allowed per visit" });
  }
});

export const vlmResultSchema = z.object({
  relevance: z.enum(["RELEVANT", "IRRELEVANT", "UNKNOWN"]),
  observedObjects: z.array(text),
  reason: text,
  modelVersion: id,
  evidenceIds: ids,
}).strict();

export const verificationResultSchema = z.object({
  taskId: id,
  contractVersion: version,
  evidenceIds: ids,
  ruleFindings: z.array(text),
  fulfillmentState: fulfillmentStateSchema,
  reason: text.optional(),
  recommendedAction: z.enum(["REQUEST_RESUBMISSION", "HUMAN_REVIEW", "ACCEPT"]).optional(),
  modelVersion: id.optional(),
  vlm: vlmResultSchema.optional(),
}).strict();

export const reportItemSchema = z.object({
  taskId: id,
  evidenceIds: ids,
  verificationIds: ids,
  issueIds: ids,
  fulfillmentState: fulfillmentStateSchema,
  note: text.optional(),
}).strict();
export const reportSnapshotSchema = z.object({
  orderId: id,
  contractVersion: version,
  items: z.array(reportItemSchema).max(100),
  state: z.enum(["DRAFT", "READY_FOR_REVIEW", "ACCEPTED", "DISPUTED"]),
  generatedAt: z.string().datetime({ offset: true }),
  summary: z.string().max(120).optional(),
  generationMode: z.enum(["model", "rule"]).optional(),
}).strict();
/** Model-generated reports cannot perform the owner's acceptance. */
export const reportDraftSchema = reportSnapshotSchema.extend({ state: z.literal("DRAFT") });

const candidateProviderSchema = z.object({
  providerId: id,
  distanceM: z.number().nonnegative(),
  demo: z.boolean(),
}).strict();
const scoped = z.object({ orderId: id }).strict();
const verificationWithIdSchema = verificationResultSchema.extend({ verificationId: id });

/** Model inputs select work; trusted implementations produce and validate business results. */
export const toolContracts = {
  get_order_context: { input: scoped, output: authorizedAgentContextSchema, sideEffect: false },
  parse_request: {
    input: scoped.extend({ requestId: id, rawText: text, known: requestKnownFieldsSchema.optional() }),
    output: parsedRequestSchema,
    sideEffect: true,
  },
  draft_care_contract: {
    input: scoped,
    output: z.object({ contractId: id, version, draft: careContractDraftSchema, mode: z.enum(["fake", "real"]).optional(), modelAttempts: z.number().int().min(0).max(2).optional(), fallbackReason: id.optional() }).strict(),
    sideEffect: true,
  },
  list_matching_providers: { input: scoped, output: z.array(candidateProviderSchema), sideEffect: false },
  create_tasks: {
    input: scoped.extend({ contractVersion: version }),
    output: z.object({ visitId: id, taskIds: ids }).strict(),
    sideEffect: true,
  },
  inspect_evidence: {
    input: scoped.extend({ taskId: id }),
    output: verificationWithIdSchema,
    sideEffect: true,
  },
  open_issue: {
    input: scoped.extend({ taskId: id.optional(), type: exceptionTypeSchema, reason: text, evidenceIds: ids.optional() }),
    output: issueContextSchema,
    sideEffect: true,
  },
  request_evidence_fix: {
    input: scoped.extend({ issueId: id, reason: text }),
    output: z.object({ notificationId: id }).strict(),
    sideEffect: true,
  },
  recheck_issue: {
    input: scoped.extend({ issueId: id, newEvidenceIds: ids.min(1) }),
    output: z.object({ issue: issueContextSchema, verification: verificationWithIdSchema }).strict(),
    sideEffect: true,
  },
  draft_report: {
    input: scoped,
    output: z.object({ reportId: id, version, report: reportDraftSchema }).strict(),
    sideEffect: true,
  },
  suggest_pet_update: {
    input: scoped.extend({ reportId: id }),
    output: z.object({ eventId: id, suggestions: z.array(z.object({ petId: id, field: z.enum(["diet", "personality", "careNotes"]), suggestion: text, requiresOwnerConfirmation: z.literal(true) }).strict()) }).strict(),
    sideEffect: true,
  },
} as const;
export type ToolName = keyof typeof toolContracts;
export const agentToolNameSchema = z.enum(["get_order_context", "parse_request", "draft_care_contract", "list_matching_providers", "create_tasks", "inspect_evidence", "open_issue", "request_evidence_fix", "recheck_issue", "draft_report", "suggest_pet_update"]);
export const agentToolCallSchema = z.object({ id, name: agentToolNameSchema, arguments: z.unknown() }).strict();
export type AgentToolCall = z.infer<typeof agentToolCallSchema>;

const cardBase = z.object({ id, mode: z.enum(["fake", "real"]) });
const petDraftSchema = agentPetContextSchema.omit({ petId: true }).extend({ birthApprox: text.optional() });
export const dialogueCardSchema = z.discriminatedUnion("kind", [
  cardBase.extend({ kind: z.literal("PET_PROFILE_CONFIRM"), requiresConfirmation: z.literal(true), data: petDraftSchema }).strict(),
  cardBase.extend({ kind: z.literal("REQUEST_CONFIRM"), requiresConfirmation: z.literal(true), data: parsedRequestSchema }).strict(),
  cardBase.extend({ kind: z.literal("CONTRACT_CONFIRM"), requiresConfirmation: z.literal(true), data: careContractDraftSchema }).strict(),
  cardBase.extend({ kind: z.literal("PROVIDER_CANDIDATES"), requiresConfirmation: z.literal(true), data: z.object({ orderId: id, candidates: z.array(candidateProviderSchema) }).strict() }).strict(),
  cardBase.extend({ kind: z.literal("ORDER_PROGRESS"), requiresConfirmation: z.literal(false), data: z.object({ orderId: id, status: orderStatusSchema, summary: text }).strict() }).strict(),
  cardBase.extend({ kind: z.literal("REPORT"), requiresConfirmation: z.literal(true), data: z.object({ reportId: id, report: reportSnapshotSchema }).strict() }).strict(),
]);
export type DialogueCard = z.infer<typeof dialogueCardSchema>;
