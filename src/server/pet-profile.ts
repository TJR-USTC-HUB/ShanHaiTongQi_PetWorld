import { z } from "zod";

const note = z.string().trim().max(2000);
export const customFieldSchema = z.object({
  label: z.string().trim().min(1).max(30),
  value: z.string().trim().min(1).max(400),
});
export const corePetProfileSchema = z.object({
  coatColor: note.optional(),
  weight: z.union([z.number().finite().nonnegative().max(1000), z.string().trim().max(40)]).optional(),
  temperament: note.optional(),
  dietaryTaboo: z.union([note, z.array(note).max(50)]).optional(),
  careReminders: z.union([note, z.array(note).max(50)]).optional(),
  customFields: z.array(customFieldSchema).max(20).optional(),
  ownerArchivedAt: z.string().nullable().optional(),
}).passthrough();

export function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeCustomFields(value: unknown): Array<{ label: string; value: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is { label: unknown; value: unknown } => Boolean(item && typeof item === "object"))
    .map((item) => ({
      label: typeof item.label === "string" ? item.label.trim().slice(0, 30) : "",
      value: typeof item.value === "string" ? item.value.trim().slice(0, 400) : "",
    }))
    .filter((item) => item.label && item.value)
    .slice(0, 20);
}

/** Keep historic mobile field names and the current profile contract consistent.
 * Only keys supplied by this change are normalized; unrelated stored data is retained. */
export function profileAliases(change: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...change };
  for (const [canonical, legacy] of Object.entries({ coatColor: "color", temperament: "personality", dietaryTaboo: "taboos", careReminders: "careNotes" })) {
    if (Object.hasOwn(change, canonical)) normalized[legacy] = change[canonical];
    else if (Object.hasOwn(change, legacy)) normalized[canonical] = change[legacy];
  }
  if (Object.hasOwn(change, "customFields")) {
    normalized.customFields = normalizeCustomFields(change.customFields);
  }
  return normalized;
}
