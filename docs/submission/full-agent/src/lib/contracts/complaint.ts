import { z } from "zod";

export const complaintStatusSchema = z.enum([
  "SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT",
  "ANSWERED", "CLOSED", "WITHDRAWN",
]);
export const complaintCategorySchema = z.enum([
  "SERVICE_INCOMPLETE", "EVIDENCE_MISMATCH", "LATE_OR_ABSENT",
  "PET_ABNORMAL", "FEE_DISPUTE", "COMMUNICATION", "OTHER",
]);
export const complaintVerdictSchema = z.enum(["UPHELD", "PARTLY_UPHELD", "NOT_UPHELD"]);
export const complaintResolutionSchema = z.enum(["REFUND_FULL", "REFUND_PARTIAL", "REDO", "EXPLAIN_ONLY"]);
export const complaintPrioritySchema = z.enum(["NORMAL", "HIGH"]);
export const complaintIdempotencyKeySchema = z.string().trim().min(8).max(128);
const bodySchema = z.string().trim().min(1).max(4_000);
const mediaIdsSchema = z.array(z.string().min(1)).max(6).default([]);

export const createComplaintSchema = z.object({
  orderId: z.string().min(1), category: complaintCategorySchema,
  description: bodySchema, mediaIds: mediaIdsSchema,
  requestedResolution: z.string().trim().min(1).max(500),
  idempotencyKey: complaintIdempotencyKeySchema,
}).strict();
export const complaintMessageSchema = z.object({ body: bodySchema, mediaIds: mediaIdsSchema, idempotencyKey: complaintIdempotencyKeySchema }).strict();
export const adminComplaintMessageSchema = z.object({ body: bodySchema, internal: z.boolean(), idempotencyKey: complaintIdempotencyKeySchema }).strict();
export const complaintActionSchema = z.object({ idempotencyKey: complaintIdempotencyKeySchema }).strict();
export const complaintRequestSchema = complaintActionSchema.extend({
  target: z.enum(["RESPONDENT", "COMPLAINANT"]), message: bodySchema,
}).strict();
export const complaintResolveSchema = complaintActionSchema.extend({
  verdict: complaintVerdictSchema, resolutionType: complaintResolutionSchema,
  refundCents: z.number().int().min(0), reply: bodySchema,
}).strict();

export type ComplaintStatus = z.infer<typeof complaintStatusSchema>;
export type ComplaintCategory = z.infer<typeof complaintCategorySchema>;
export type CreateComplaintInput = z.infer<typeof createComplaintSchema>;
export type ComplaintMessageInput = z.infer<typeof complaintMessageSchema>;
export type AdminComplaintMessageInput = z.infer<typeof adminComplaintMessageSchema>;
export type ComplaintRequestInput = z.infer<typeof complaintRequestSchema>;
export type ComplaintResolveInput = z.infer<typeof complaintResolveSchema>;
