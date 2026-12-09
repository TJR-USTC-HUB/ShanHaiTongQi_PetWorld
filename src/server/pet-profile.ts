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

/** Keep historic mobile field names and the current profile contract consistent.
 * Only keys supplied by this change are normalized; unrelated stored data is retained. */
export function profileAliases(change: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...change };
  for (const [canonical, legacy] of Object.entries({ coatColor: "color", temperament: "personality", dietaryTaboo: "taboos", careReminders: "careNotes" })) {
    if (Object.hasOwn(change, canonical)) normalized[legacy] = change[canonical];
    else if (Object.hasOwn(change, legacy)) normalized[canonical] = change[legacy];
  }
  return normalized;
}
