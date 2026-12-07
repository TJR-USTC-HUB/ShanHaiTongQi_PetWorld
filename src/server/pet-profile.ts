import { z } from "zod";

const note = z.string().trim().max(2000);
export const corePetProfileSchema = z.object({
  coatColor: note.optional(),
  weight: z.union([z.number().finite().nonnegative().max(1000), z.string().trim().max(40)]).optional(),
  temperament: note.optional(),
  dietaryTaboo: z.union([note, z.array(note).max(50)]).optional(),
  careReminders: z.union([note, z.array(note).max(50)]).optional(),
}).passthrough();

export function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
