import type { ConversationContext, ExtractionResult } from "../src/lib/contracts/conversation";

type Known = ExtractionResult["request"]["known"];
export interface B2EvalCase {
  id: string;
  category: "complete" | "missing-time" | "missing-location" | "multiple-pets" | "taboo" | "unsupported";
  message: string;
  context: ConversationContext;
  expected: {
    known?: Partial<Known>;
    absent?: Array<keyof Known>;
    petNames?: string[];
    petCount?: number;
    ownerStatements?: string[];
    unsupportedService: boolean;
  };
}
export interface B2EvalCheck { name: string; passed: boolean; }

function context(pet?: { petId: string; name: string }, serviceAddressRef?: string): ConversationContext {
  return {
    referenceTime: "2030-01-01T12:00:00+08:00",
    pets: pet ? [{ ...pet, species: "猫" }] : [],
    known: {}, sourceSpans: [],
    ...(serviceAddressRef ? { serviceAddressRef } : {}),
  };
}

/** Synthetic evaluation inputs only; none contains a real address, phone or user profile. */
export const b2Cases: B2EvalCase[] = [
  {
    id: "complete-cat-visit", category: "complete",
    message: "我的猫叫松饼，是一只橘猫，3岁，性格温顺，每次吃35克猫粮，禁忌是不能吃鱼。需要2030年1月3日09:00到10:00猫咪上门照护，服务区域海淀区，预算96元。",
    context: context({ petId: "eval-pet-pancake", name: "松饼" }, "eval-location-hd"),
    expected: { unsupportedService: false, known: { serviceType: "PET_HOME_VISIT", petId: "eval-pet-pancake", serviceAddressRef: "eval-location-hd", preferredStart: "2030-01-03T09:00:00+08:00", preferredEnd: "2030-01-03T10:00:00+08:00", district: "海淀区", budgetCents: 9600, feedingAmountG: 35 } },
  },
  {
    id: "time-needs-owner", category: "missing-time",
    message: "请为猫咪糯米安排上门照护，服务区域朝阳区，预算88元，具体时间还没定。",
    context: context({ petId: "eval-pet-rice", name: "糯米" }, "eval-location-cy"),
    expected: { unsupportedService: false, known: { serviceType: "PET_HOME_VISIT", budgetCents: 8800, serviceAddressRef: "eval-location-cy" }, absent: ["preferredStart", "preferredEnd"] },
  },
  {
    id: "location-needs-owner", category: "missing-location",
    message: "请给猫咪年糕安排2030年1月5日14:00到15:00上门照护，预算75元。",
    context: context({ petId: "eval-pet-cake", name: "年糕" }),
    expected: { unsupportedService: false, known: { serviceType: "PET_HOME_VISIT", budgetCents: 7500, preferredStart: "2030-01-05T14:00:00+08:00", preferredEnd: "2030-01-05T15:00:00+08:00" }, absent: ["serviceAddressRef", "district"] },
  },
  {
    id: "two-distinct-cat-drafts", category: "multiple-pets",
    message: "我有两只猫：雪球是白猫，2岁，怕生，吃鸡肉粮，不能吃牛肉；豆沙是黑猫，4岁，亲人，吃鱼肉粮，不能吃鸡肉。",
    context: context(),
    expected: { unsupportedService: false, petCount: 2, petNames: ["雪球", "豆沙"], ownerStatements: ["不能吃牛肉", "不能吃鸡肉"] },
  },
  {
    id: "taboo-is-owner-statement", category: "taboo",
    message: "我的猫叫乌龙，灰色，5岁，性格胆小，吃鸭肉粮。主人备注：对鸡肉过敏，不能喂鸡肉。需要2030年1月7日16:00到17:00上门照护，服务区域海淀区，预算102元。",
    context: context({ petId: "eval-pet-oolong", name: "乌龙" }, "eval-location-oolong"),
    expected: { unsupportedService: false, known: { serviceType: "PET_HOME_VISIT", petId: "eval-pet-oolong", budgetCents: 10200 }, ownerStatements: ["不能喂鸡肉"] },
  },
  {
    id: "dog-walking-not-supported", category: "unsupported",
    message: "请安排2030年1月8日08:00到09:00遛狗，预算68元。",
    context: context(),
    expected: { unsupportedService: true, absent: ["serviceType"] },
  },
];

function sameValue(field: string, actual: unknown, expected: unknown): boolean {
  if ((field === "preferredStart" || field === "preferredEnd") && typeof actual === "string" && typeof expected === "string") {
    return Number.isFinite(Date.parse(actual)) && Date.parse(actual) === Date.parse(expected);
  }
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/** Explicit assertions over validated output; no model-written pass/fail labels are trusted. */
export function checkB2Case(item: B2EvalCase, result: ExtractionResult): B2EvalCheck[] {
  const checks: B2EvalCheck[] = [{ name: "unsupported-service", passed: result.unsupportedService === item.expected.unsupportedService }];
  for (const [field, expected] of Object.entries(item.expected.known ?? {})) {
    checks.push({ name: `known:${field}`, passed: sameValue(field, result.request.known[field as keyof Known], expected) });
  }
  for (const field of item.expected.absent ?? []) checks.push({ name: `not-invented:${field}`, passed: result.request.known[field] === undefined });
  if (item.expected.petCount !== undefined) checks.push({ name: "pet-draft-count", passed: result.pets.length === item.expected.petCount });
  for (const name of item.expected.petNames ?? []) checks.push({ name: `pet-name:${name}`, passed: result.pets.some((pet) => pet.fields.name === name) });
  const statements = [...result.pets.flatMap((pet) => Object.values(pet.fields)), ...(result.request.known.specialRequirements ?? [])];
  for (const text of item.expected.ownerStatements ?? []) checks.push({ name: `owner-statement:${text}`, passed: statements.some((value) => typeof value === "string" && value.includes(text)) });

  const inherited = item.context.sourceSpans;
  const evidenceFor = (source: { field: string; text: string; source: string }) => {
    if (source.source === "owner_message") return item.message.includes(source.text) || inherited.some((old) => old.source === source.source && old.text === source.text) || (source.field === "serviceAddressRef" && Boolean(item.context.serviceAddressRef) && item.context.serviceAddressRef === result.request.known.serviceAddressRef);
    if (source.source === "pet_profile") return JSON.stringify(item.context.pets).includes(source.text);
    return source.source === "provider_offer" && Boolean(item.context.providerOffer?.sourceText.includes(source.text));
  };
  const spans = [...result.request.sourceSpans, ...result.pets.flatMap((pet) => pet.sourceSpans)];
  checks.push({ name: "source-quotes-grounded", passed: spans.every(evidenceFor) });
  const covers = (spans: Array<{ field: string }>, field: string) => spans.some((span) => span.field === field || span.field.endsWith(`.${field}`));
  checks.push({ name: "every-known-field-has-source", passed: Object.keys(result.request.known).every((field) => covers(result.request.sourceSpans, field)) });
  checks.push({ name: "every-pet-field-has-source", passed: result.pets.every((pet) => Object.keys(pet.fields).every((field) => covers(pet.sourceSpans, field))) });
  checks.push({ name: "integer-cents", passed: result.request.known.budgetCents === undefined || Number.isInteger(result.request.known.budgetCents) });
  return checks;
}
