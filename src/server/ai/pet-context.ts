import { assertOwner } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { redactSensitivePayload } from "@/server/privacy/redaction";

export const NON_DIAGNOSTIC_DISCLAIMER = "以上仅为基于宠物档案与日常照护知识的参考建议，不构成执业兽医诊断或处方；如宠物出现持续异常或急性症状，请立即前往正规宠物医院就诊。";

const emergencyRules: ReadonlyArray<readonly [string, RegExp]> = [
  ["抽搐", /抽搐|惊厥|抽筋不停/],
  ["呼吸困难", /呼吸困难|喘不过气|呼吸不畅|不能呼吸|窒息/],
  ["吐血", /吐血|呕血|呕吐物带血/],
  ["便血", /便血|拉血|血便|大便带血/],
  ["休克", /休克|昏迷|失去意识/],
  ["尿闭", /尿闭|无尿|没有尿液|尿不出来|排不出尿|不出尿|排尿困难/],
  ["持续呕吐超24小时", /(?:持续|反复|一直)?(?:呕吐|吐了)[^。！？；\n]{0,14}(?:2[4-9]|[3-9]\d|\d{3,})\s*(?:小时|h)|(?:呕吐|吐了|一直吐)[^。！？；\n]{0,14}(?:一天|一整天|两天|几天|二十四小时)/i],
  ...["巧克力", "葡萄", "百合", "洋葱", "老鼠药", "灭鼠药"].map((food) => [
    `误食${food}`,
    new RegExp(`(?:吃|吞|舔|啃|误食)[^。！？；\\n]{0,20}${food}|${food}[^。！？；\\n]{0,12}(?:被吃|被吞|吃了|吞了|舔了)`),
  ] as const),
];

export function detectEmergencySymptom(question: string): { isEmergency: boolean; matchedKeywords: string[] } {
  const normalized = question.normalize("NFKC");
  const matchedKeywords = emergencyRules.filter(([, pattern]) => pattern.test(normalized)).map(([keyword]) => keyword);
  return { isEmergency: matchedKeywords.length > 0, matchedKeywords };
}

const safetyHints: ReadonlyArray<readonly [RegExp, string]> = [
  [/巧克力|可可/, "食物禁忌：巧克力和可可制品应放在宠物接触不到的地方，怀疑误食应立即联系宠物医院。"],
  [/葡萄/, "食物禁忌：不要给狗喂葡萄或葡萄干，怀疑误食应立即联系宠物医院。"],
  [/百合/, "植物禁忌：猫应远离百合及其花粉和花瓶水，怀疑接触或误食应立即联系宠物医院。"],
  [/洋葱|大蒜/, "食物禁忌：避免给猫狗喂洋葱、大蒜或含这些配料的食物。"],
  [/鼠药/, "家居安全：鼠药须妥善存放，怀疑误食应立即联系宠物医院并保留包装。"],
  [/喂养|喂食|换粮|猫粮|狗粮|饮水/, "日常喂养：提供清洁饮水，按照宠物体况及主粮包装的喂养指南安排餐量，换粮时逐步过渡。"],
];

export function lookupLocalSafetyHints(question: string): string[] {
  return safetyHints.filter(([pattern]) => pattern.test(question)).map(([, hint]) => hint);
}

// The shared redactor handles field names. Free text needs a separate check.
export function redactCareQaText(value: string): string {
  const sensitive = /地址|住址|定位|门禁|门锁|开门码|密码|电话|手机|联系方式|\b(?:address|phone|passcode|gate\s*code)\b|(?:\d[\s()+.\-]*){7,}|[\p{Script=Han}]{1,20}(?:省|市|区|县|镇|村|路|街|巷|弄|小区|大厦|公寓)\s*\d|\d+\s*(?:号楼|栋|单元|室)|\b\d+\s+[a-z][a-z .]+\s(?:street|st|road|rd|avenue|ave|lane|ln)\b/iu;
  return sensitive.test(value.normalize("NFKC")) ? "[REDACTED]" : value;
}

function contextText(value: unknown, limit = 120): string | null {
  return typeof value === "string" ? redactCareQaText(value).slice(0, limit) : null;
}

function contextTags(value: unknown): string[] {
  const tags = Array.isArray(value) ? value : [value];
  return tags.filter((tag): tag is string => typeof tag === "string").slice(0, 8).map((tag) => redactCareQaText(tag).slice(0, 80));
}

export async function buildPetContextSnapshot(petId: string, userId: string) {
  const pet = await assertOwner(petId, userId);
  const profile = pet.profile && typeof pet.profile === "object" && !Array.isArray(pet.profile) ? pet.profile : {};
  const now = new Date();
  const entries = await prisma.careEntry.findMany({
    where: { petId, pet: { ownerId: userId }, reviewStatus: "CONFIRMED", occurredAt: { gte: new Date(now.getTime() - 7 * 86_400_000), lte: now } },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: 20,
    select: { type: true, value: true, unit: true, occurredAt: true },
  });
  const snapshot = redactSensitivePayload({
    petId: pet.id,
    profileVersion: pet.profileVersion,
    profile: {
      name: contextText(pet.name), species: contextText(pet.species), breed: contextText(profile.breed),
      weightKg: typeof profile.weightKg === "number" ? profile.weightKg : null,
      neutered: typeof profile.neutered === "boolean" ? profile.neutered : null,
      temperament: contextTags(profile.temperament ?? profile.personality),
      contraindications: contextTags(profile.contraindications),
      allergies: contextTags(profile.allergies),
    },
    careEntries: entries.map(({ type, value, unit, occurredAt }) => ({
      type: contextText(type, 40), value: contextText(value, 80), unit: contextText(unit, 20), occurredAt: occurredAt.toISOString(),
    })),
  });
  return {
    ...snapshot,
    promptContext: [
      "档案字段依次为名称、物种、品种、体重（千克）、是否绝育、性格、禁忌、过敏，null 表示未知。",
      JSON.stringify(Object.values(snapshot.profile)),
      "近七天已确认记录，依次为时间、类型、数值、单位。",
      JSON.stringify(snapshot.careEntries.map(({ occurredAt, type, value, unit }) => [occurredAt, type, value, unit])),
    ].join("\n"),
  };
}
