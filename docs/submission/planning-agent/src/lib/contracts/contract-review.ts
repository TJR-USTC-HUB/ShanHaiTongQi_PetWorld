import { z } from "zod";
import { serviceTypeSchema } from "./service-type";

const text = z.string().trim().min(1).max(4_000);
export const contractReviewDetailsSchema = z.object({
  vaccinationStatus: text.optional(), waterType: text.optional(), suppliesLocation: text.optional(),
  emergencyPlan: text.optional(), cancellationTerms: text.optional(), foodBrand: text.optional(),
  feedingAmountG: z.number().positive().finite().optional(),
  serviceType: serviceTypeSchema.optional(),
  preferredStart: z.string().datetime({ offset: true }).optional(), preferredEnd: z.string().datetime({ offset: true }).optional(),
  durationMinutes: z.number().int().positive().optional(), district: text.optional(), budgetCents: z.number().int().nonnegative().optional(),
}).strict();
export type ContractReviewDetails = z.infer<typeof contractReviewDetailsSchema>;

/** A click confirms one exact immutable proposal, including its server quote. */
export const contractConsentSchema = z.object({
  contractId: z.string().min(1), contractHash: z.string().regex(/^[a-f\d]{64}$/i),
  quoteCents: z.number().int().nonnegative(), acceptQuote: z.literal(true), acceptCancellationTerms: z.literal(true),
}).strict();
export type ContractConsent = z.infer<typeof contractConsentSchema>;

export const productContractActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("draft"), ownerEdits: z.string().trim().max(1000).optional() }).strict(),
  z.object({ action: z.literal("update_details"), details: contractReviewDetailsSchema }).strict(),
  contractConsentSchema.extend({ action: z.literal("approve") }).strict(),
]);
