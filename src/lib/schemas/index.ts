import { z } from "zod";

export const errorCodeSchema = z.enum(["INVALID_INPUT", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "RATE_LIMITED", "INTERNAL_ERROR", "BOOKING_STATE_CONFLICT", "DEMO_MODE_REQUIRED"]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;
export const sourceRefSchema = z.object({ kind: z.enum(["pet_profile", "care_entry", "general_guidance"]), path: z.string().min(1), recordId: z.string().optional(), displayLabel: z.string().min(1) });
export type SourceRef = z.infer<typeof sourceRefSchema>;
export const publicPetSchema = z.object({ id: z.string(), slug: z.string(), name: z.string(), species: z.string(), birthApprox: z.string().nullable(), avatarUrl: z.string().nullable(), publicBio: z.string().nullable(), publicPersonality: z.string().nullable(), publicDiet: z.string().nullable(), publicCareNotes: z.string().nullable() });
export type PublicPet = z.infer<typeof publicPetSchema>;
export const demoKeySchema = z.enum(["A", "B", "C", "ADMIN"]);
export const loginSchema = z.object({ phone: z.string().max(40).optional(), code: z.string().max(20).optional(), demoKey: demoKeySchema.optional() });
export const createPetSchema = z.object({ name: z.string().trim().min(1).max(40), species: z.string().trim().min(1).max(30), birthApprox: z.string().trim().max(30).optional(), profile: z.record(z.unknown()).optional(), publicPrefs: z.record(z.unknown()).optional() });
export const updatePetSchema = createPetSchema.partial();
export function success<T>(data: T) { return { data }; }
export function failure(code: ErrorCode, message: string) { return { error: { code, message } }; }

export const petEventTypeSchema = z.enum(["care_entry", "service_completed", "activity_attended"]);
export const bookingStatusSchema = z.enum(["pending", "confirmed", "in_service", "completed", "declined", "cancelled"]);
export const providerStatusSchema = z.enum(["pending", "needs_more_info", "approved", "rejected", "suspended"]);
export const activityStatusSchema = z.enum(["draft", "published", "cancelled", "ended"]);
export const helpRequestStatusSchema = z.enum(["open", "assigned", "done", "cancelled"]);
export const conversationTypeSchema = z.enum(["direct", "group", "activity_group"]);
