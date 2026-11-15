import { z } from "zod";
import { agentPetContextSchema, careContractDraftObjectSchema, contractQuestionSchema, contractSourceSchema, contractTaskSchema, orderContextSchema, parsedRequestSchema, toolContracts } from "./agent";
import type { OrderDomainServices } from "./index";
import { serviceTypeSchema, supportedSpeciesSchema } from "./service-type";

export const careTaskCodeSchema = z.enum(["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "VENTILATE", "PICKUP", "BATH", "GROOM", "TRIM", "WALK", "CHECKOUT"]);
export type CareTaskCode = z.infer<typeof careTaskCodeSchema>;
export const carePetSnapshotSchema = agentPetContextSchema.extend({
  species: supportedSpeciesSchema,
  breed: z.string().min(1).optional(), catCount: z.number().int().positive().optional(),
  taboos: z.string().min(1).optional(), healthNotes: z.string().min(1).optional(),
  feeding: z.object({ foodBrand: z.string().min(1).optional(), amountG: z.number().positive().finite().optional() }).strict().optional(),
});
export const sourcedCareDetailSchema = z.object({
  value: z.string().min(1).max(4000), source: contractSourceSchema.extend({ kind: z.enum(["pet_profile", "request"]), recordId: z.string().min(1) }),
}).strict().refine((detail) => detail.source.text.includes(detail.value), "CARE_DETAIL_NOT_GROUNDED");
const sourcedFeedingAmountSchema = z.object({
  value: z.number().positive().finite(),
  source: contractSourceSchema.extend({ kind: z.literal("request"), recordId: z.string().min(1) }),
}).strict().refine((detail) => detail.source.text.includes(String(detail.value)), "CARE_DETAIL_NOT_GROUNDED");
export const careContractInputSchema = z.object({
  order: orderContextSchema,
  nextVersion: z.number().int().positive(),
  pet: carePetSnapshotSchema,
  /** 同一订单里的其他宠物（pet 是主宠物）。有它时协议为每只宠物各生成一组任务。 */
  extraPets: z.array(carePetSnapshotSchema).max(5).optional(),
  request: parsedRequestSchema,
  provider: z.object({
    providerId: z.string().min(1), serviceTypes: z.array(serviceTypeSchema),
    taskCodes: z.array(careTaskCodeSchema), quoteCents: z.number().int().nonnegative().optional(),
    availableWindow: z.object({ start: z.string().datetime({ offset: true }), end: z.string().datetime({ offset: true }) }).strict().optional(),
    cancellationTerms: z.string().min(1).optional(), pricingTerms: z.string().min(1).optional(),
  }).strict().optional(),
  ownerCancellationTerms: sourcedCareDetailSchema.optional(),
  commercialReview: z.object({ priceDisagreement: z.boolean().optional(), cancellationDisagreement: z.boolean().optional() }).strict().optional(),
  careDetails: z.object({
    vaccinationStatus: sourcedCareDetailSchema.optional(), waterType: sourcedCareDetailSchema.optional(),
    suppliesLocation: sourcedCareDetailSchema.optional(), emergencyPlan: sourcedCareDetailSchema.optional(),
  }).strict().optional(),
  feedingOverride: z.object({ foodBrand: sourcedCareDetailSchema.optional(), amountG: sourcedFeedingAmountSchema.optional() }).strict().optional(),
  taskPreferences: z.array(z.object({
    code: careTaskCodeSchema, action: z.enum(["include", "omit"]),
    // A may supply this only from an authenticated owner's explicit request.
    ownerQuote: z.string().min(1),
  }).strict()).max(20).default([]),
  historyOmissions: z.array(z.object({ code: careTaskCodeSchema, reportId: z.string().min(1), quote: z.string().min(1) }).strict()).max(20).default([]),
}).strict().superRefine((input, ctx) => {
  if (input.pet.petId !== input.order.petId || input.request.known.petId && input.request.known.petId !== input.order.petId) ctx.addIssue({ code: "custom", message: "CARE_INPUT_PET_SCOPE_MISMATCH" });
  if (input.provider && input.order.providerId && input.provider.providerId !== input.order.providerId) ctx.addIssue({ code: "custom", message: "CARE_INPUT_PROVIDER_SCOPE_MISMATCH" });
  for (const detail of [input.ownerCancellationTerms, ...Object.values(input.careDetails ?? {})]) {
    if (detail && (detail.source.kind === "request" ? detail.source.recordId !== input.request.requestId : detail.source.recordId !== input.pet.petId)) ctx.addIssue({ code: "custom", message: "CARE_DETAIL_SCOPE_MISMATCH" });
  }
  if (input.ownerCancellationTerms && input.ownerCancellationTerms.source.kind !== "request") ctx.addIssue({ code: "custom", message: "CARE_OWNER_TERMS_SOURCE_MISMATCH" });
  for (const detail of Object.values(input.feedingOverride ?? {})) {
    if (detail && (detail.source.kind !== "request" || detail.source.recordId !== input.request.requestId)) ctx.addIssue({ code: "custom", message: "CARE_FEEDING_SOURCE_MISMATCH" });
  }
  for (const preference of input.taskPreferences) {
    if (!input.request.known.specialRequirements?.some((text) => text.includes(preference.ownerQuote))) ctx.addIssue({ code: "custom", message: "CARE_TASK_PREFERENCE_NOT_GROUNDED" });
  }
});
export type CareContractInput = z.infer<typeof careContractInputSchema>;

export const careVerificationQuestionSchema = contractQuestionSchema.extend({
  kind: z.enum(["number", "choice"]), expectedAnswer: z.union([z.number().finite(), z.string().min(1)]),
  expectedSource: contractQuestionSchema.shape.expectedSource.unwrap().extend({ kind: z.literal("pet_profile"), recordId: z.string().min(1) }),
}).superRefine((question, ctx) => {
  if (question.kind === "number" && typeof question.expectedAnswer !== "number" || question.kind === "choice" && (typeof question.expectedAnswer !== "string" || !question.options?.includes(question.expectedAnswer))) ctx.addIssue({ code: "custom", message: "CARE_QUESTION_ANSWER_MISMATCH" });
});
export const personalizedCareContractSchema = careContractDraftObjectSchema.required({
  serviceType: true, petId: true, visitWindow: true, pricing: true, specialInstructions: true, conflicts: true, omittedTasks: true, approval: true,
}).extend({
  tasks: z.array(contractTaskSchema.required({ required: true, evidenceRequirements: true, sources: true }).extend({
    code: careTaskCodeSchema, verificationQuestions: z.array(careVerificationQuestionSchema).max(2).optional(),
  })).min(2).max(40),
}).superRefine((draft, ctx) => {
  // 任务唯一性按“代码 + 对象宠物”；单只宠物时对象为空，与原来一致
  const keys = draft.tasks.map((task) => `${task.code}:${task.subject?.petId ?? ""}`);
  const codes = draft.tasks.map((task) => task.code);
  if (new Set(keys).size !== keys.length || !codes.includes("CHECKIN") || !codes.includes("CHECKOUT")) ctx.addIssue({ code: "custom", message: "CARE_REQUIRED_BOUNDARIES" });
  // 核验题上限：每只宠物各 2 道
  const questionsBySubject = new Map<string, number>();
  for (const task of draft.tasks) questionsBySubject.set(task.subject?.petId ?? "", (questionsBySubject.get(task.subject?.petId ?? "") ?? 0) + (task.verificationQuestions?.length ?? 0));
  if ([...questionsBySubject.values()].some((count) => count > 2)) ctx.addIssue({ code: "custom", message: "CARE_QUESTION_LIMIT" });
  const minimumEvidence: Record<CareTaskCode, string[]> = { CHECKIN: ["LOCATION_EVENT"], FEED: ["IN_APP_IMAGE", "FEED_AMOUNT_TEXT"], WATER: ["BEFORE_IMAGE", "AFTER_IMAGE"], LITTER: ["BEFORE_IMAGE", "AFTER_IMAGE"], OBSERVE: ["OBSERVATION_TEXT"], VENTILATE: ["OBSERVATION_TEXT"], PICKUP: ["OBSERVATION_TEXT"], BATH: ["BEFORE_IMAGE", "AFTER_IMAGE"], GROOM: ["BEFORE_IMAGE", "AFTER_IMAGE"], TRIM: ["BEFORE_IMAGE", "AFTER_IMAGE"], WALK: ["WALK_TRACK_DATA"], CHECKOUT: ["CHECKOUT_EVENT", "FINAL_CHECKLIST"] };
  for (const task of draft.tasks) {
    const checks = task.checks ?? [];
    // Legacy drafts use the evidenceRequirements field. New capability-driven
    // drafts may replace photo evidence when PHOTO_CAPTURE is disabled, while
    // still requiring at least one objective check (validated by the AI layer).
    const photoCheck = checks.some((item) => item.capability === "PHOTO_CAPTURE");
    if (!task.required || checks.length === 0 && minimumEvidence[task.code].some((kind) => !task.evidenceRequirements.includes(kind as typeof task.evidenceRequirements[number])) || photoCheck && minimumEvidence[task.code].some((kind) => /IMAGE/.test(kind) && !task.evidenceRequirements.includes(kind as typeof task.evidenceRequirements[number]))) ctx.addIssue({ code: "custom", message: "CARE_REQUIRED_EVIDENCE" });
    if (task.evidenceRequirements.includes("BEFORE_IMAGE") && !task.requiredEvidence.includes("BEFORE") || task.evidenceRequirements.includes("AFTER_IMAGE") && !task.requiredEvidence.includes("AFTER") || task.evidenceRequirements.includes("IN_APP_IMAGE") && !task.requiredEvidence.includes("SINGLE")) ctx.addIssue({ code: "custom", message: "CARE_IMAGE_ROLE_MISMATCH" });
  }
});
export type PersonalizedCareContract = z.infer<typeof personalizedCareContractSchema>;
export const careContractResultSchema = z.object({
  draft: personalizedCareContractSchema, mode: z.enum(["fake", "real"]), modelAttempts: z.number().int().min(0).max(2), fallbackReason: z.string().min(1).optional(),
}).strict();
export type CareContractResult = z.infer<typeof careContractResultSchema>;
export const draftCareContractToolResultSchema = toolContracts.draft_care_contract.output;

/** A must authenticate drafting rights, scope the request/pet/provider, allocate a fresh version,
 * and atomically persist that version without changing approval or order state. */
export interface CareContractDomainServices extends Pick<OrderDomainServices, "readOrderContext" | "writeContractDraft"> {
  readCareContractInput(orderId: string, actorId: string): Promise<CareContractInput>;
}
