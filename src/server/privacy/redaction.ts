import { createHash } from "node:crypto";
import type { CareEntry, Pet } from "@prisma/client";

export const REDACTION_POLICY_VERSION = "v5.1";

/** 确定性 JSON 序列化（递归按 key 字典序排列），避免 PostgreSQL jsonb 键重排导致 contentHash 漂移。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

type RedactionPolicy = {
  allowAddress?: boolean;
  allowGateCode?: boolean;
  allowPhone?: boolean;
  allowContact?: boolean;
};

const sensitiveFields = new Map<string, keyof RedactionPolicy>([
  ["address", "allowAddress"],
  ["addressdetail", "allowAddress"],
  ["detailedaddress", "allowAddress"],
  ["serviceaddress", "allowAddress"],
  ["addresssnapshot", "allowAddress"],
  ["serviceaddresssnapshot", "allowAddress"],
  ["gatecode", "allowGateCode"],
  ["gatepassword", "allowGateCode"],
  ["doorcode", "allowGateCode"],
  ["doorpassword", "allowGateCode"],
  ["entrycode", "allowGateCode"],
  ["accesscode", "allowGateCode"],
  ["phone", "allowPhone"],
  ["phonenumber", "allowPhone"],
  ["mobile", "allowPhone"],
  ["mobilephone", "allowPhone"],
  ["telephone", "allowPhone"],
  ["contactphone", "allowPhone"],
  ["contact", "allowContact"],
  ["contactname", "allowContact"],
  ["contactinfo", "allowContact"],
]);

export function redactSensitivePayload<T>(payload: T, policy: RedactionPolicy = {}): T {
  function redact(value: unknown): unknown {
    if (typeof value === "string") {
      let result = value;
      if (!policy.allowPhone) {
        result = result.replace(/(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g, "[REDACTED]");
      }
      if (!policy.allowGateCode) {
        result = result.replace(/((?:门禁码?|门锁密码|开门密码|gate\s*code|door\s*(?:code|password))\s*[:：=]?\s*)[A-Za-z0-9#*-]+/gi, "$1[REDACTED]");
      }
      if (!policy.allowAddress) {
        result = result.replace(/[\u4e00-\u9fa5]{2,12}(?:省|市|区|县|路|街|巷|号院|小区|大厦)[\u4e00-\u9fa5A-Za-z0-9-]{1,24}(?:号楼|栋|单元|室|号)/g, "[REDACTED]");
      }
      return result;
    }
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value !== "object" || value instanceof Date) return value;

    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      const fieldPolicy = sensitiveFields.get(key.toLowerCase().replace(/[_-]/g, ""));
      const isAmbiguousContact = fieldPolicy === "allowContact"
        && (typeof child === "number" || (typeof child === "string" && /\p{Number}/u.test(child)));
      const allowed = (!fieldPolicy || policy[fieldPolicy] === true)
        && (!isAmbiguousContact || (policy.allowPhone === true && policy.allowGateCode === true));
      return [key, allowed ? redact(child) : "[REDACTED]"];
    }));
  }
  return redact(payload) as T;
}

type ShareCareEntry = Pick<CareEntry, "type" | "value" | "unit" | "occurredAt" | "shareable" | "reviewStatus">;

function stringTags(value: unknown) {
  return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === "string") : [];
}

export function buildShareSnapshotPayload(pet: Pick<Pet, "name" | "species" | "profile">, careEntries: readonly ShareCareEntry[]) {
  const profile = pet.profile && typeof pet.profile === "object" && !Array.isArray(pet.profile) ? pet.profile : {};
  const payload = {
    name: pet.name,
    species: pet.species,
    breed: typeof profile.breed === "string" ? profile.breed : null,
    weightKg: typeof profile.weightKg === "number" ? profile.weightKg : null,
    neutered: typeof profile.neutered === "boolean" ? profile.neutered : null,
    allergies: stringTags(profile.allergies),
    contraindications: stringTags(profile.contraindications),
    stressHistory: stringTags(profile.stressHistory),
    careEntries: careEntries
      .filter((entry) => entry.shareable && entry.reviewStatus === "CONFIRMED")
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(0, 10)
      .map(({ type, value, unit, occurredAt }) => ({ type, value, unit, occurredAt: occurredAt.toISOString() })),
  };

  return { payload, contentHash: createHash("sha256").update(canonicalJson(payload)).digest("hex") };
}
