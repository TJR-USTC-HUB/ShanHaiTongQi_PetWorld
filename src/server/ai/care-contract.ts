import { createHash } from "node:crypto";
import { z } from "zod";
import {
  careContractInputSchema, careContractResultSchema, isHomeVisitService, normalizeSpecies, providerCoversService, speciesKind, type SpeciesKind, personalizedCareContractSchema,
  type CareContractInput, type CareContractResult, type CareTaskCode, type ContractEvidence, type ContractSource, type PersonalizedCareContract,
} from "@/lib/contracts";
import {
  CAPABILITY_REGISTRY, DEFAULT_CAPABILITY_LIMITS, capabilityCheckSchema, capabilityPromptPayload,
  getEnabledCapabilities, validateCapabilityParams, type CapabilityCheck, type CapabilityId,
} from "@/lib/contracts/capabilities";
import { sanitizeConversationText } from "./conversation-extractor";
import { type LlmAdapter } from "./llm";
import { createProductLlmAdapter } from "./usage-store";

const templates: Array<{ code: CareTaskCode; title: string; instruction: string; evidence: ContractEvidence[]; roles: Array<"BEFORE" | "AFTER" | "SINGLE"> }> = [
  { code: "CHECKIN", title: "到场签到", instruction: "到场签到。", evidence: ["LOCATION_EVENT"], roles: [] },
  { code: "FEED", title: "按约定喂食", instruction: "喂食，记录实际投喂量。", evidence: ["IN_APP_IMAGE", "FEED_AMOUNT_TEXT"], roles: ["SINGLE"] },
  { code: "WATER", title: "清洁并换水", instruction: "换水，拍前后对比。", evidence: ["BEFORE_IMAGE", "AFTER_IMAGE"], roles: ["BEFORE", "AFTER"] },
  { code: "LITTER", title: "清理猫砂", instruction: "清理猫砂，拍前后对比。", evidence: ["BEFORE_IMAGE", "AFTER_IMAGE"], roles: ["BEFORE", "AFTER"] },
  { code: "OBSERVE", title: "观察并记录", instruction: "记录宠物状态；有异常立即联系主人。", evidence: ["OBSERVATION_TEXT"], roles: [] },
  { code: "CHECKOUT", title: "终检并签退", instruction: "终检并签退。", evidence: ["CHECKOUT_EVENT", "FINAL_CHECKLIST"], roles: [] },
];
type ServiceFamily = "VISIT" | "GROOMING" | "WALKING";
const familyOf = (serviceType: unknown): ServiceFamily => serviceType === "PET_GROOMING" ? "GROOMING" : serviceType === "DOG_WALKING" ? "WALKING" : "VISIT";
/** 洗护美容：每个项目一个任务，服务前后各拍一张，由视觉模型对比。 */
const groomingTemplates: Record<"BATH" | "GROOM" | "TRIM", (typeof templates)[number]> = {
  BATH: { code: "BATH", title: "洗澡", instruction: "洗澡并吹干，用主人认可的洗护用品；服务前后各拍一张全身照。", evidence: ["BEFORE_IMAGE", "AFTER_IMAGE"], roles: ["BEFORE", "AFTER"] },
  GROOM: { code: "GROOM", title: "美容造型", instruction: "按主人确认的造型和项目操作；服务前后各拍一张全身照。", evidence: ["BEFORE_IMAGE", "AFTER_IMAGE"], roles: ["BEFORE", "AFTER"] },
  TRIM: { code: "TRIM", title: "剪毛", instruction: "按主人确认的长度和部位剪毛；服务前后各拍一张同角度全身照。", evidence: ["BEFORE_IMAGE", "AFTER_IMAGE"], roles: ["BEFORE", "AFTER"] },
};
const observeTemplate = templates.find((item) => item.code === "OBSERVE")!;
function templatesFor(family: ServiceFamily, items: readonly string[], minutes: number | undefined): typeof templates {
  const checkin = templates.find((item) => item.code === "CHECKIN")!; const checkout = templates.find((item) => item.code === "CHECKOUT")!;
  if (family === "GROOMING") {
    const codes = new Set<"BATH" | "GROOM" | "TRIM">();
    for (const item of items.length ? items : ["洗澡"]) codes.add(/剪毛|剃毛|推毛/.test(item) ? "TRIM" : /洗澡|洗护|沐浴/.test(item) ? "BATH" : "GROOM");
    return [checkin, ...(["BATH", "GROOM", "TRIM"] as const).filter((code) => codes.has(code)).map((code) => groomingTemplates[code]),
      { ...observeTemplate, instruction: "记录情绪和皮肤、毛发状况；有异常立即联系主人。" }, checkout];
  }
  if (family === "WALKING") {
    const planned = minutes ? ` 约定 ${minutes} 分钟。` : "";
    return [checkin, { code: "WALK", title: "遛狗（全程定位）", instruction: `牵好牵引绳遛狗，不松绳、不让狗接触陌生动物、不喂食路边食物。点“开始遛狗”后保持手机定位开启，结束时点“结束遛狗”；系统按轨迹核对时长和移动距离。${planned}`, evidence: ["WALK_TRACK_DATA"], roles: [] },
      { ...observeTemplate, instruction: "记录狗的状态、排泄和路上异常；有异常立即联系主人。" }, checkout];
  }
  return templates;
}
/** 遛狗的最低时长与距离：按约定时长的 80% 和每分钟约 30 米估算（偏宽松，只拦明显没遛的情况）。 */
export function walkExpectation(durationMinutes: number | undefined): { minMinutes: number; minMeters: number } {
  const minMinutes = Math.max(10, Math.round((durationMinutes ?? 30) * 0.8));
  return { minMinutes, minMeters: minMinutes * 30 };
}
type TaskOverride = { title: string; instruction: string };
/** 按物种调整的任务模板：猫狗以外的宠物由同一套证据框架生成，不再被整体拒绝。 */
const speciesProfiles: Record<SpeciesKind, { foodSubject: string; colorWord: string; litter: TaskOverride | null; water?: TaskOverride }> = {
  cat: { foodSubject: "盛好猫粮的猫碗", colorWord: "毛色", litter: { title: "清理猫砂", instruction: "清理猫砂，拍前后对比。" } },
  dog: { foodSubject: "盛好狗粮的食盆", colorWord: "毛色", litter: null },
  bird: { foodSubject: "盛好饲料的食罐", colorWord: "羽色", litter: { title: "清理笼底粪盘", instruction: "清理笼底粪盘并换垫纸，拍前后对比。" } },
  fish: { foodSubject: "投喂后的鱼缸（需能看到饲料与鱼）", colorWord: "体色", litter: null,
    water: { title: "检查水质并换水", instruction: "记录水温水质并换水，拍前后对比；不自行投放药剂。" } },
  small: { foodSubject: "盛好食物的食盆", colorWord: "毛色", litter: { title: "清理笼具垫料", instruction: "更换垫料并清理，拍前后对比。" } },
  reptile: { foodSubject: "放好食物的食盆（或投喂后的饲养箱）", colorWord: "体色", litter: { title: "清理饲养箱", instruction: "清理饲养箱里的粪便和残食，拍前后对比；不自行投放药剂。" } },
  other: { foodSubject: "盛好食物的食盆", colorWord: "外观特征", litter: null },
};
const medical = /药|剂量|诊断|治疗|处方|注射/;
const privateText = /\[REDACTED[^\]]*\]/;
const usable = (text: string | undefined): text is string => Boolean(text?.trim() && !privateText.test(text));
const safeClauses = (text: string) => text.split(/[，,。；;\n]+/).map((clause) => clause.trim()).filter(usable);
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function hashCareContract(draft: Omit<PersonalizedCareContract, "contentHash"> | PersonalizedCareContract): string {
  const { contentHash: _ignored, ...content } = draft as PersonalizedCareContract;
  void _ignored;
  return createHash("sha256").update(canonical(content)).digest("hex");
}
function source(kind: ContractSource["kind"], field: string, text: string, recordId?: string): ContractSource {
  return { kind, field, text, ...(recordId ? { recordId } : {}) };
}
function cleanInput(raw: unknown): CareContractInput {
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") return sanitizeConversationText(value);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)]));
    return value;
  };
  try { return careContractInputSchema.parse(clean(careContractInputSchema.parse(raw))); }
  catch { throw new Error("CARE_CONTRACT_INPUT_INVALID"); }
}

export type CareContractGenerationOptions = {
  /** Runtime capability switches supplied by the operator console. */
  capabilities?: Partial<Record<CapabilityId, boolean>>;
  /** Previous version and owner edits are included only when replanning. */
  previousDraft?: unknown;
  ownerEdits?: string;
  limits?: Partial<typeof DEFAULT_CAPABILITY_LIMITS>;
};

function effectiveLimits(options: CareContractGenerationOptions): { photos: number; questions: number; inputs: number } {
  const ownerAskedForFewerPhotos = /少拍|减少照片|照片少一点/.test(options.ownerEdits ?? "");
  return {
    ...DEFAULT_CAPABILITY_LIMITS,
    ...(ownerAskedForFewerPhotos ? { photos: 5 } : {}),
    ...options.limits,
  };
}

const sensitiveModelText = /(?:门禁|门锁|密码|验证码|手机号|手机|电话)\s*[:：]?\s*[^，,。；;\s]+|1[3-9]\d{9}|(?:[一二三四五六七八九十\d]+(?:栋|楼|室|号)|[^，,。；;\s]*(?:大厦|小区|园区|路|街道)[^，,。；;\s]*)/gi;
function redactModelText(value: string): string {
  return value.replace(sensitiveModelText, "[已隐藏]").replace(/\[REDACTED[^\]]*\]/g, "[已隐藏]");
}

function authorizedPetForModel(pet: CareContractInput["pet"]) {
  return Object.fromEntries(Object.entries({
    petId: pet.petId, name: pet.name, species: pet.species, breed: pet.breed,
    catCount: pet.catCount, color: pet.color, personality: pet.personality,
    diet: pet.diet, taboos: pet.taboos, feeding: pet.feeding, careNotes: pet.careNotes,
  }).filter(([, value]) => value !== undefined).map(([key, value]) => [key, typeof value === "string" ? redactModelText(value) : value]));
}

function capabilityForEnabled(id: CapabilityId, enabled: Set<CapabilityId>) {
  return enabled.has(id) ? CAPABILITY_REGISTRY[id] : undefined;
}

function check(id: string, capability: CapabilityId, params: Record<string, unknown>, explanation: string, expect?: CapabilityCheck["expect"]): CapabilityCheck {
  return capabilityCheckSchema.parse({ id, capability, params, objective: CAPABILITY_REGISTRY[capability].objective, explanation, ...(expect ? { expect } : {}) });
}

function templateChecks(task: CareTaskCode, input: CareContractInput, amountG: number | undefined, enabled: Set<CapabilityId>): CapabilityCheck[] {
  const can = (id: CapabilityId) => capabilityForEnabled(id, enabled);
  if (task === "BATH" || task === "GROOM" || task === "TRIM") {
    const title = groomingTemplates[task].title;
    const expectation = task === "BATH" ? "CLEANER" : task === "TRIM" ? "SHORTER" : "STYLED";
    const result: CapabilityCheck[] = [];
    if (can("PHOTO_CAPTURE")) result.push(
      check(`${task}-BEFORE`, "PHOTO_CAPTURE", { role: "BEFORE", subject: `${title}前的宠物（全身正面）` }, "能说明已提交服务前的照片。"),
      check(`${task}-AFTER`, "PHOTO_CAPTURE", { role: "AFTER", subject: `${title}后的宠物（全身正面）` }, "能说明已提交服务后的照片。"));
    if (can("PHOTO_COMPARE") && can("PHOTO_CAPTURE")) result.push(check(`${task}-COMPARE`, "PHOTO_COMPARE", { expectation, subject: `${title}前后的同一只宠物` }, "由视觉模型辅助判断前后是否同一只宠物、画面是否有可见变化；不据此断言服务质量。"));
    return result.length ? result : [check(`${task}-NOTE`, "TEXT_NOTE", { label: `${title}记录` }, "能说明服务者是否提交了操作记录。")];
  }
  if (task === "WALK") {
    const expect = walkExpectation(input.request.known.durationMinutes);
    return can("WALK_TRACK") ? [check("WALK-TRACK", "WALK_TRACK", expect, `能说明遛狗时长是否达到约定（不少于 ${expect.minMinutes} 分钟）、累计移动距离是否达到约定（不少于 ${expect.minMeters} 米）。`)]
      : [check("WALK-NOTE", "TEXT_NOTE", { label: "遛狗记录（时长、路线）" }, "能说明服务者是否提交了遛狗记录。")];
  }
  if (task === "CHECKIN") return can("LOCATION_CHECK") ? [check("CHECKIN-LOCATION", "LOCATION_CHECK", { phase: "ARRIVAL", label: "到场" }, "能说明定位是否在约定服务地点附近。", undefined)] : [check("CHECKIN-NOTE", "TEXT_NOTE", { label: "到场记录" }, "能说明服务者是否提交了到场记录。")];
  if (task === "CHECKOUT") return can("LOCATION_CHECK") ? [check("CHECKOUT-LOCATION", "LOCATION_CHECK", { phase: "DEPARTURE", label: "离开" }, "能说明定位是否在约定服务地点附近。", undefined)] : [check("CHECKOUT-NOTE", "TEXT_NOTE", { label: "签退记录" }, "能说明服务者是否提交了签退记录。")];
  if (task === "FEED") {
    const result: CapabilityCheck[] = [];
    if (can("PHOTO_CAPTURE")) result.push(check("FEED-PHOTO", "PHOTO_CAPTURE", { role: "SINGLE", subject: speciesProfiles[speciesKind(input.pet.species)].foodSubject }, "能说明已提交一张与喂食任务对应的照片。"));
    if (amountG !== undefined && can("NUMERIC_INPUT")) {
      const sourcePath = input.request.known.feedingAmountG !== undefined ? "request.known.feedingAmountG" : "pet.feeding.amountG";
      result.push(check("FEED-AMOUNT", "NUMERIC_INPUT", { label: "实际投喂克数", unit: "g" }, "能说明填写的投喂量是否与已确认约定值一致。", { op: "eq", value: amountG, source: sourcePath }));
    }
    return result.length ? result : [check("FEED-NOTE", "TEXT_NOTE", { label: "喂食记录" }, "能说明服务者是否提交了喂食记录。")];
  }
  if (task === "WATER" || task === "LITTER") {
    const profile = speciesProfiles[speciesKind(input.pet.species)];
    const title = task === "WATER" ? (profile.water ? "检查水质并换水" : "换水") : (profile.litter?.title ?? "清理猫砂");
    if (can("PHOTO_CAPTURE")) return [
      check(`${task}-BEFORE`, "PHOTO_CAPTURE", { role: "BEFORE", subject: `${title}前的容器` }, "能说明已提交操作前的照片。"),
      check(`${task}-AFTER`, "PHOTO_CAPTURE", { role: "AFTER", subject: `${title}后的容器` }, "能说明已提交操作后的照片。"),
    ];
    return [check(`${task}-NOTE`, "TEXT_NOTE", { label: `${title}记录` }, "能说明服务者是否提交了操作记录。")];
  }
  return [check("OBSERVE-NOTE", "TEXT_NOTE", { label: "观察记录" }, "能说明是否提交了观察文字，并扫描高风险关键词。")];
}

function photoCount(tasks: Array<{ checks?: CapabilityCheck[] }>): number {
  return tasks.reduce((total, task) => total + (task.checks ?? []).filter((item) => item.capability === "PHOTO_CAPTURE").length, 0);
}

/** Apply a lower owner burden without removing objective checks. Optional
 * observation photos are dropped first; if necessary an entire before/after
 * pair is replaced with a text record. */
function applyPhotoLimit(tasks: Array<{ code: CareTaskCode; title?: string; checks?: CapabilityCheck[]; evidenceRequirements?: ContractEvidence[]; requiredEvidence: Array<"BEFORE" | "AFTER" | "SINGLE"> }>, limit: number): void {
  const dropPhotos = (code: CareTaskCode) => {
    const task = tasks.find((item) => item.code === code);
    if (!task || !(task.checks ?? []).some((item) => item.capability === "PHOTO_CAPTURE")) return;
    task.checks = [check(`${code}-NOTE`, "TEXT_NOTE", { label: `${code === "WATER" ? "换水" : code === "LITTER" ? (task.title || "清理猫砂") : "记录"}` }, "能说明服务者是否提交了操作记录。")];
    task.evidenceRequirements = (task.evidenceRequirements ?? []).filter((item) => !/IMAGE/.test(item));
    task.requiredEvidence = task.requiredEvidence.filter((role) => role !== "BEFORE" && role !== "AFTER" && role !== "SINGLE");
  };
  if (photoCount(tasks) <= limit) return;
  dropPhotos("OBSERVE");
  if (photoCount(tasks) > limit) dropPhotos("LITTER");
  if (photoCount(tasks) > limit) dropPhotos("WATER");
  if (photoCount(tasks) > limit) dropPhotos("FEED");
}

function buildModelChecks(raw: unknown, template: PersonalizedCareContract): PersonalizedCareContract["tasks"] {
  const parsed = z.array(z.object({ taskCode: z.string().min(1), checks: z.array(capabilityCheckSchema).max(20) }).strict()).max(20).parse(raw);
  const byCode = new Map(parsed.map((entry) => [entry.taskCode, entry.checks]));
  if (new Set(parsed.map((entry) => entry.taskCode)).size !== parsed.length || parsed.some((entry) => !template.tasks.some((task) => task.code === entry.taskCode)) || parsed.some((entry) => byCode.get(entry.taskCode)?.length === 0)) throw new Error("CAPABILITY_TASK_SELECTION_INVALID");
  return template.tasks.map((task) => ({ ...task, checks: byCode.has(task.code) ? byCode.get(task.code) : task.checks ?? [] }));
}

export type CapabilityValidation = { ok: true; draft: PersonalizedCareContract; warnings: string[] } | { ok: false; errors: string[] };

/** Deterministic 6.5 checks. It never trusts a model's `objective` flag. */
export function validateCareContractCapabilities(rawDraft: unknown, rawInput: unknown, options: CareContractGenerationOptions = {}): CapabilityValidation {
  const input = cleanInput(rawInput);
  const draft = personalizedCareContractSchema.parse(rawDraft);
  const enabled = new Set(getEnabledCapabilities(options.capabilities).map((item) => item.id));
  const limits = effectiveLimits(options);
  const errors: string[] = [];
  const warnings: string[] = [];
  const normalized = structuredClone(draft);
  let photos = 0; let questions = 0; let inputs = 0;
  const privateText = /(?:门禁|门锁|密码|验证码|手机号|手机|电话)\s*[:：]?|1[3-9]\d{9}|(?:栋|楼|室|号|大厦|小区)/i;
  for (const task of normalized.tasks) {
    const checks = task.checks ?? [];
    const objective = checks.some((item) => item.objective && CAPABILITY_REGISTRY[item.capability].objective);
    if (task.required !== false && !objective) errors.push(`TASK_NO_OBJECTIVE_CHECK:${task.code}`);
    for (const item of checks) {
      const capability = capabilityForEnabled(item.capability, enabled);
      if (!capability) { errors.push(`CAPABILITY_DISABLED:${item.capability}`); continue; }
      if (!validateCapabilityParams(item)) { errors.push(`CAPABILITY_PARAMS_INVALID:${item.id}`); continue; }
      if (privateText.test(JSON.stringify(item))) errors.push(`CAPABILITY_PRIVATE_TEXT:${item.id}`);
      if (item.capability === "PHOTO_CAPTURE") photos += capability.burden.photos ?? 0;
      if (item.capability === "CHOICE_QUESTION" || item.capability === "NUMBER_QUESTION") questions += capability.burden.questions ?? 0;
      if (item.capability === "NUMERIC_INPUT") inputs += capability.burden.inputs ?? 0;
      if (item.expect) {
        const expected = resolveExpectedValue(item.expect.source, input);
        if (expected === undefined || Array.isArray(expected) && Array.isArray(item.expect.value) && expected.join("|") !== item.expect.value.join("|")) {
          delete item.expect;
          warnings.push(`EXPECTATION_UNGROUNDED:${item.id}`);
        } else if (!Array.isArray(item.expect.value) && expected !== item.expect.value) {
          delete item.expect;
          warnings.push(`EXPECTATION_MISMATCH:${item.id}`);
        }
      }
    }
    if ((task.code === "CHECKIN" && !checks.some((item) => item.capability === "LOCATION_CHECK")) || (task.code === "CHECKOUT" && !checks.some((item) => item.capability === "LOCATION_CHECK"))) errors.push(`BOUNDARY_LOCATION_REQUIRED:${task.code}`);
  }
  if (photos > limits.photos) errors.push("CAPABILITY_PHOTO_LIMIT");
  if (questions > limits.questions) errors.push("CAPABILITY_QUESTION_LIMIT");
  if (inputs > limits.inputs) errors.push("CAPABILITY_INPUT_LIMIT");
  if (errors.length) return { ok: false, errors };
  normalized.contentHash = hashCareContract(normalized);
  return { ok: true, draft: personalizedCareContractSchema.parse(normalized), warnings };
}

function resolveExpectedValue(sourcePath: string, input: CareContractInput): unknown {
  if (sourcePath === "contract.tasks.FEED") return input.request.known.feedingAmountG ?? input.pet.feeding?.amountG;
  if (sourcePath === "pet.feeding.amountG") return input.pet.feeding?.amountG;
  if (sourcePath === "pet.diet") {
    const values = [...(input.pet.diet ?? "").matchAll(/每次(?:投喂|喂食|喂)?\s*(\d+(?:\.\d+)?)\s*(?:克|g\b)/gi)].map((match) => Number(match[1]));
    return new Set(values).size === 1 ? values[0] : undefined;
  }
  if (sourcePath === "pet.catCount") return input.pet.catCount;
  if (sourcePath === "pet.color") return input.pet.color;
  if (sourcePath === "pet.breed") return input.pet.breed;
  if (sourcePath === "pet.name") return input.pet.name;
  if (sourcePath === "request.known.feedingAmountG") return input.request.known.feedingAmountG;
  return undefined;
}

/** All facts, evidence and actions come from authenticated input and fixed rules.
 * The model can only order the already-approved text fragments, never author actions. */
function buildSingleTemplate(raw: unknown, options: CareContractGenerationOptions = {}): PersonalizedCareContract {
  const input = cleanInput(raw);
  const enabled = new Set(getEnabledCapabilities(options.capabilities).map((item) => item.id));
  const { pet, request, provider } = input;
  const known = request.known;
  const conflicts: PersonalizedCareContract["conflicts"] = [];
  const instructions: PersonalizedCareContract["specialInstructions"] = [];
  const prohibitions: NonNullable<PersonalizedCareContract["prohibitions"]> = [];
  const problem = (code: string, fields: string[], question: string, sources: ContractSource[] = []) => conflicts.push({ code, fields, question: `待双方确认：${question}`, sources });
  const note = (id: string, text: string, sources: ContractSource[]) => { if (usable(text)) instructions.push({ id, text, sources }); };
  const petSource = (field: string, text: string) => source("pet_profile", field, text, pet.petId);
  function requestSource(field: string): ContractSource | undefined {
    const span = request.sourceSpans.find((item) => item.field === field && usable(item.text));
    if (!span) return undefined;
    return source(span.source === "pet_profile" ? "pet_profile" : span.source === "provider_offer" ? "provider_offer" : "request", field, span.text,
      span.source === "pet_profile" ? pet.petId : span.source === "provider_offer" ? provider?.providerId : request.requestId);
  }
  for (const field of Object.keys(known)) if (field !== "serviceAddressRef" && !requestSource(field)) problem("UNSOURCED_REQUEST_FIELD", [field], `请确认需求字段 ${field} 的原始来源。`);
  const trusted = <K extends keyof typeof known>(field: K): (typeof known)[K] => requestSource(field) ? known[field] : undefined;
  const petSpecies = normalizeSpecies(pet.species);
  const profile = speciesProfiles[speciesKind(pet.species)];
  const family = familyOf(known.serviceType);
  const templates = templatesFor(family, trusted("serviceItems") ?? [], trusted("durationMinutes"));
  if (family === "WALKING" && speciesKind(pet.species) !== "dog") problem("UNSUPPORTED_SERVICE", ["serviceType", "species"], "遛狗服务只适用于狗，请确认宠物种类。");
  if (!petSpecies || !isHomeVisitService(known.serviceType)) problem("UNSUPPORTED_SERVICE", ["serviceType", "species"], "请确认宠物的种类和服务类型（上门喂养照护、洗护美容或遛狗）。");

  const start = trusted("preferredStart");
  const duration = trusted("durationMinutes");
  const statedEnd = trusted("preferredEnd");
  const end = statedEnd ?? (start && duration ? new Date(Date.parse(start) + duration * 60_000).toISOString() : undefined);
  if (!start || !end) problem("MISSING_VISIT_WINDOW", ["preferredStart", "preferredEnd"], "请确认服务开始时间与结束时间或时长。");
  if (start && end && (Date.parse(end) <= Date.parse(start) || duration && statedEnd && Date.parse(end) - Date.parse(start) < duration * 60_000)) problem("TIME_WINDOW_CONFLICT", ["preferredStart", "preferredEnd", "durationMinutes"], "时间窗口与时长有冲突，请主人和服务方确认。", request.sourceSpans.filter((span) => /preferred|duration/.test(span.field)).map((span) => source("request", span.field, span.text, request.requestId)));
  if (provider?.availableWindow && start && end && (Date.parse(provider.availableWindow.end) <= Date.parse(provider.availableWindow.start) || Date.parse(start) < Date.parse(provider.availableWindow.start) || Date.parse(end) > Date.parse(provider.availableWindow.end))) problem("PROVIDER_TIME_CONFLICT", ["visitWindow", "provider.availableWindow"], "需求时间超出服务方可服务窗口，请双方确认。");
  const budgetCents = trusted("budgetCents");
  const offeredPriceCents = provider?.quoteCents;
  if (budgetCents === undefined || offeredPriceCents === undefined) problem("MISSING_PRICE", ["budgetCents", "provider.quoteCents"], "请确认预算和服务方报价，草案不代表已同意价格。");
  // Amounts/quote tiers are supplied by A. Never derive a service price from textual tiers here.
  if (input.commercialReview?.priceDisagreement || budgetCents !== undefined && offeredPriceCents !== undefined && offeredPriceCents !== budgetCents) problem("PRICE_CONFLICT", ["budgetCents", "provider.quoteCents", "provider.pricingTerms"], "客户出价与商户报价存在分歧；价格由后端核定，生成器不代双方接受。", [requestSource("budgetCents"), provider?.pricingTerms ? source("provider_offer", "pricingTerms", provider.pricingTerms, provider.providerId) : offeredPriceCents !== undefined ? source("provider_offer", "quoteCents", String(offeredPriceCents), provider!.providerId) : undefined].filter((item): item is ContractSource => Boolean(item)));
  const ownerTerms = input.ownerCancellationTerms;
  const ownerCancellationTerms = usable(ownerTerms?.value) ? ownerTerms.value : undefined;
  const providerCancellationTerms = usable(provider?.cancellationTerms) ? provider.cancellationTerms : undefined;
  if (!ownerCancellationTerms || !providerCancellationTerms) problem("MISSING_CANCELLATION_TERMS", ["ownerCancellationTerms", "provider.cancellationTerms"], "请双方补充并确认各自的取消条款。");
  const cancellationConflict = input.commercialReview?.cancellationDisagreement || Boolean(ownerCancellationTerms && providerCancellationTerms && ownerCancellationTerms !== providerCancellationTerms);
  if (cancellationConflict) problem("CANCELLATION_CONFLICT", ["ownerCancellationTerms", "provider.cancellationTerms"], "客户与商户的取消条款不同，请双方确认；不单方选择任一条款。", [ownerTerms?.source, providerCancellationTerms ? source("provider_offer", "cancellationTerms", providerCancellationTerms, provider!.providerId) : undefined].filter((item): item is ContractSource => Boolean(item)));
  const detailLabels = { vaccinationStatus: "疫苗情况", waterType: "饮水类型", suppliesLocation: "用品位置", emergencyPlan: "应急方案（异常联系、授权与处置安排）" };
  for (const field of (Object.keys(detailLabels) as Array<keyof typeof detailLabels>).filter((key) => family === "VISIT" || key === "vaccinationStatus" || key === "emergencyPlan")) {
    const detail = input.careDetails?.[field];
    const missing = !usable(detail?.value) || /未知|未提供|未补齐|待补|不详|未明确|不确定/.test(detail.value);
    // 疫苗情况、饮水类型选填：没填就如实告诉宠托师“未知”，不挡住主人确认
    if (missing && (field === "vaccinationStatus" || field === "waterType")) note(`detail-${field}`, `${detailLabels[field]}：未知（主人未提供，请现场留意）`, detail ? [detail.source] : [source("request", field, "未知", input.order.orderId)]);
    else if (missing) problem(`MISSING_${field.replace(/[A-Z]/g, (char) => `_${char}`).toUpperCase()}`, [field], `${detailLabels[field]}尚未补齐，请双方确认。`, detail ? [detail.source] : []);
    else note(`detail-${field}`, `${detailLabels[field]}：${detail.value}`, [detail.source]);
  }

  // 肠胃敏感：不换粮、不加餐、定时定量，如实记录进食和排泄（非诊断）；写进喂食任务和要点，体现这只宠物的个性化
  const gut = usable(pet.healthNotes) && /肠胃|消化|软便|拉肚子/.test(pet.healthNotes!) ? pet.healthNotes : undefined;
  if (gut) note("gut", "肠胃敏感：不更换主粮、不额外加餐，按主人确认的量定时投喂；如实记录进食和排泄情况，异常联系主人，不作诊断。", [petSource("healthNotes", gut)]);
  // 症状观察与按医嘱喂药：只记录观察、照主人转述的医嘱执行；不诊断、不推荐药物和剂量、不自行用药（AGENTS.md 禁止项）
  const symptom = usable(pet.healthNotes) && /呕吐|拉肚子|腹泻|软便|咳嗽|没精神|食欲|不吃|打喷嚏|流鼻涕|流眼泪|发烧|瘸|跛|红肿|脱毛|掉毛|抓挠|受伤|症状|生病|不舒服|发抖/.test(pet.healthNotes!) ? pet.healthNotes : undefined;
  if (symptom) note("symptom", "症状观察：每次上门记录精神、进食、饮水和排泄，并拍照；记下症状有没有加重；出现抽搐、呼吸困难、持续呕吐、便血或尿不出，立即联系主人并建议马上就医。只记录，不作诊断，不自行用药。", [petSource("healthNotes", symptom)]);
  const medicationText = [pet.healthNotes, pet.careNotes].find((text) => usable(text) && /喂药|吃药|服药|滴.{0,2}药|涂药|兽医开|医嘱|处方/.test(text!));
  if (medicationText) {
    note("medication", "按兽医医嘱喂药：药名和用法以主人提供的医嘱原话为准，不自行调整、不加量、不喂主人未确认的药；喂药后记录时间和宠物的反应，有异常立即联系主人。", [petSource(pet.healthNotes === medicationText ? "healthNotes" : "careNotes", medicationText!)]);
    prohibitions.push({ id: "medication-no-self-adjust", text: "禁止自行更换药物、增减药量或喂食主人未确认的药。", sources: [petSource(pet.healthNotes === medicationText ? "healthNotes" : "careNotes", medicationText!)] });
  }
  const shy = usable(pet.personality) && /怕生|胆小|不亲人/.test(pet.personality) && !/不怕生|不胆小/.test(pet.personality);
  if (shy) {
    const text = `怕生，保持距离：不强行抱起、追赶或触碰；非侵入取证，避免打扰；若${petSpecies ?? "宠物"}躲藏，如实记录躲藏和未能观察的情况。`;
    const sources = [petSource("personality", pet.personality!)];
    note("shy", text, sources); prohibitions.push({ id: "shy-no-force", text: "禁止强行抱起、追赶或强迫接触。", sources });
  }
  const perFeedAmounts = usable(pet.diet) && !medical.test(pet.diet) ? [...pet.diet.matchAll(/每次(?:投喂|喂食|喂)?\s*(\d+(?:\.\d+)?)\s*(?:克|g\b)/gi)].map((match) => Number(match[1])) : [];
  if (new Set(perFeedAmounts).size > 1) problem("AMBIGUOUS_FEED_AMOUNT", ["diet"], "档案里出现不同的每次投喂量，请主人确认本次克数。", [petSource("diet", pet.diet!)]);
  const orderFood = input.feedingOverride?.foodBrand;
  const orderAmount = input.feedingOverride?.amountG;
  const profileBrand = usable(pet.feeding?.foodBrand) && !medical.test(pet.feeding.foodBrand) ? pet.feeding.foodBrand : undefined;
  const foodBrandConflict = Boolean(orderFood && profileBrand && orderFood.value !== profileBrand);
  if (foodBrandConflict) problem("FOOD_BRAND_CONFLICT", ["feeding.foodBrand", "feedingOverride.foodBrand"], "档案与本次需求的食物品牌不同，请主人确认后修正资料。", [petSource("feeding.foodBrand", profileBrand!), orderFood!.source]);
  const foodBrand = foodBrandConflict ? undefined : usable(orderFood?.value) && !medical.test(orderFood.value) ? orderFood.value : profileBrand;
  const medicalFeeding = usable(pet.feeding?.foodBrand) && medical.test(pet.feeding.foodBrand) || Boolean(orderFood && medical.test(orderFood.value)) || Boolean(orderAmount && medical.test(orderAmount.source.text)) || Boolean(requestSource("feedingAmountG") && medical.test(requestSource("feedingAmountG")!.text));
  if (medicalFeeding) problem("MEDICAL_REVIEW", ["feeding", "feedingAmountG"], "投喂信息含药物相关内容，须交专业人员与人工确认，不生成药物执行量。");
  const profileAmount = medicalFeeding ? undefined : pet.feeding?.amountG ?? (new Set(perFeedAmounts).size === 1 ? perFeedAmounts[0] : undefined);
  const earlierRequestAmount = trusted("feedingAmountG");
  const requestAmount = medicalFeeding ? undefined : orderAmount?.value ?? earlierRequestAmount;
  const amountConflict = profileAmount !== undefined && requestAmount !== undefined && profileAmount !== requestAmount || Boolean(orderAmount && earlierRequestAmount !== undefined && orderAmount.value !== earlierRequestAmount);
  const amountG = amountConflict ? undefined : requestAmount ?? profileAmount;
  const amountSources = [profileAmount !== undefined ? petSource(pet.feeding?.amountG !== undefined ? "feeding.amountG" : "diet", pet.feeding?.amountG !== undefined ? String(profileAmount) : pet.diet!) : undefined, earlierRequestAmount !== undefined ? requestSource("feedingAmountG") : undefined, orderAmount?.source].filter((item): item is ContractSource => Boolean(item));
  if (amountConflict) problem("FEED_AMOUNT_CONFLICT", ["feeding.amountG", "feedingAmountG"], "档案与本次需求的投喂量不同，请主人确认本次克数。", amountSources);
  if (usable(pet.diet) && !medical.test(pet.diet)) note("diet", `主人饮食原话：${pet.diet}`, [petSource("diet", pet.diet)]);
  if (foodBrand) note("food-brand", `指定食物品牌：${foodBrand}`, [orderFood?.source ?? petSource("feeding.foodBrand", foodBrand)]);
  if (amountG !== undefined) note("feed-amount", `本次投喂量：${amountG}g，服务者须填写实际投喂量。`, amountSources);
  const none = /^(?:没有|无|暂无|没|没什么|没特别)[。！!\s]*$/;
  if (usable(pet.taboos) && !none.test(pet.taboos.trim())) note("taboos", `主人禁忌原话：${pet.taboos}`, [petSource("taboos", pet.taboos)]);
  for (const field of ["healthNotes", "careNotes"] as const) if (pet[field] && !none.test(pet[field]!.trim())) {
    const clauses = field === "healthNotes" && usable(pet[field]) ? [pet[field]!] : safeClauses(pet[field]!);
    for (const [index, clause] of clauses.entries()) {
      note(index === 0 ? field : `${field}-${index}`, `${field === "healthNotes" ? "主人原话（不作医疗判断）" : "档案注意事项原话"}：${clause}`, [petSource(field, clause)]);
      if (medical.test(clause)) problem("MEDICAL_REVIEW", [field], "涉及药物、诊断或治疗的内容须由专业人员与人工确认；本草案不生成相应执行任务。", [petSource(field, clause)]);
    }
  }
  for (const [index, text] of (trusted("specialRequirements") ?? []).entries()) for (const [part, clause] of safeClauses(text).entries()) {
    note(`request-${index}-${part}`, `主人本次原话：${clause}`, [source("request", "specialRequirements", clause, request.requestId)]);
    if (medical.test(clause)) problem("MEDICAL_REVIEW", ["specialRequirements"], "涉及药物、诊断或治疗的要求须转专业人员与人工确认。", [source("request", "specialRequirements", clause, request.requestId)]);
  }
  for (const item of instructions) if (/(?:禁止|不得|不许|不要|不喂|不开|不能)/.test(item.sources[0].text)) prohibitions.push({ ...item, id: `prohibition-${item.id}`, text: item.sources[0].text });
  const tabooTexts = [pet.taboos, ...(trusted("specialRequirements") ?? [])].filter(usable);
  for (const taboo of tabooTexts) {
    const ingredient = taboo.match(/(?:不能(?:吃|喂)|不要(?:吃|喂)|禁食)([^，,。；;\s]{1,8})/)?.[1];
    if (ingredient && foodBrand?.includes(ingredient)) problem("DIET_TABOO_CONFLICT", ["feeding.foodBrand", "taboos", "specialRequirements"], "指定食物与主人明确禁忌有冲突，请主人确认，生成器不自行更换食物。", [petSource("feeding.foodBrand", foodBrand), taboo === pet.taboos ? petSource("taboos", taboo) : source("request", "specialRequirements", taboo, request.requestId)]);
  }
  for (const [index, history] of input.historyOmissions.entries()) note(`history-${index}`, `重点复核${templates.find((task) => task.code === history.code)!.title}的记录完整性；既往缺项不代表主观造假。`, [source("service_history", history.code, history.quote, history.reportId)]);

  const labels: Record<CareTaskCode, string> = { CHECKIN: "签到", FEED: "喂食|投喂|喂猫", WATER: "换水", LITTER: "清理猫砂|猫砂", OBSERVE: "观察", VENTILATE: "通风", PICKUP: "收取物品|收快递", BATH: "洗澡|洗护", GROOM: "美容|造型", TRIM: "剪毛|剃毛", WALK: "遛狗|散步", CHECKOUT: "签退" };
  const preferences = [...input.taskPreferences];
  for (const text of trusted("specialRequirements") ?? []) for (const code of Object.keys(labels) as CareTaskCode[]) {
    if (new RegExp(`^(?:本次)?(?:不用|无需|不需要|不要)(?:进行)?(?:${labels[code]})[。！!\\s]*$`).test(text)) preferences.push({ code, action: "omit", ownerQuote: text });
  }
  const omittedTasks: PersonalizedCareContract["omittedTasks"] = [];
  for (const code of Object.keys(labels) as CareTaskCode[]) {
    const prefs = preferences.filter((item) => item.code === code);
    const sources = prefs.map((pref) => source("request", "specialRequirements", pref.ownerQuote, request.requestId));
    if (new Set(prefs.map((pref) => pref.action)).size > 1) problem("TASK_PREFERENCE_CONFLICT", [code], `${templates.find((task) => task.code === code)!.title}既要求执行又要求省略，请主人确认。`, sources);
    else if (prefs.some((pref) => pref.action === "omit")) {
      if (code === "CHECKIN" || code === "CHECKOUT") problem("REQUIRED_TASK_CONFLICT", [code], "签到与签退是履约边界，不能由生成器自动移除，请人工确认需求。", sources);
      else if (code === "FEED" && (profileAmount !== undefined || requestAmount !== undefined)) problem("FEED_TASK_CONFLICT", [code, "feedingAmountG"], "同时要求省略喂食和定量投喂，请主人确认。", [...sources, ...amountSources]);
      else omittedTasks.push({ code, sources });
    }
  }
  const general = source("general_guidance", "V1.3.5.3", family === "GROOMING" ? "洗护美容固定任务与证据模板（服务前后拍照对比）" : family === "WALKING" ? "遛狗固定任务与证据模板（全程定位轨迹）" : petSpecies === "猫" ? "猫咪上门基础照护固定任务与证据模板" : `宠物上门基础照护固定任务与证据模板（${petSpecies ?? "宠物"}）`);
  const tasks = templates.filter((task) => !(task.code === "LITTER" && !profile.litter) && !omittedTasks.some((omitted) => omitted.code === task.code)).map((base) => {
    const task = base.code === "LITTER" && profile.litter ? { ...base, ...profile.litter } : base.code === "WATER" && profile.water ? { ...base, ...profile.water } : base;
    return {
    code: task.code, title: task.title,
    instruction: task.instruction + (task.code === "FEED" && gut ? "肠胃敏感：不换粮、不加餐，定时定量。" : "") + (task.code === "FEED" ? (amountConflict ? "投喂量冲突，须先由主人确认。" : `${foodBrand ? `指定品牌：${foodBrand}。` : ""}${amountG !== undefined ? `本次投喂${amountG}g。` : ""}${usable(pet.taboos) ? `主人禁忌：${pet.taboos}。` : ""}`) : "") + (task.code === "FEED" && shy ? "怕生：投喂时保持距离，放好食物后退开观察，不强行靠近或抚摸。" : "") + (task.code === "OBSERVE" && shy ? "不强行抱起、追赶或触碰，远距离观察，取证不打扰；若猫躲藏则如实记录，未看到的状态不猜测。" : ""),
    required: true,
    requiredEvidence: enabled.has("PHOTO_CAPTURE") ? [...task.roles] : task.roles.filter((role) => role === "SINGLE" && task.code === "FEED" && enabled.has("PHOTO_CAPTURE")),
    evidenceRequirements: enabled.has("PHOTO_CAPTURE") ? [...task.evidence] : task.evidence.filter((item) => !/IMAGE/.test(item)),
    sources: [general, ...(task.code === "FEED" ? instructions.filter((item) => ["diet", "food-brand", "feed-amount", "taboos"].includes(item.id)).flatMap((item) => item.sources) : []), ...(task.code === "OBSERVE" && shy ? [petSource("personality", pet.personality!)] : [])],
    verificationQuestions: [] as PersonalizedCareContract["tasks"][number]["verificationQuestions"],
    checks: templateChecks(task.code, input, amountG, enabled),
    }; });
  const extraRequests = trusted("specialRequirements") ?? [];
  const appendExtraTask = (code: CareTaskCode, title: string, instruction: string, match: RegExp) => {
    const quote = extraRequests.find((text) => match.test(text));
    if (!quote || tasks.some((task) => task.code === code)) return;
    tasks.push({ code, title, instruction, required: true, requiredEvidence: [], evidenceRequirements: ["OBSERVATION_TEXT"], sources: [source("request", "specialRequirements", quote, request.requestId)], verificationQuestions: [], checks: [check(`${code}-NOTE`, "TEXT_NOTE", { label: title }, "能说明服务者是否提交了该新增事项的记录。")] });
  };
  appendExtraTask("VENTILATE", "离开前通风", "离开前开窗通风十分钟，再确认窗户已关好。", /开窗|通风/);
  appendExtraTask("PICKUP", "离开前收取物品", "按主人本次要求收取指定物品并记录结果。", /收快递|收取物品|取件/);
  if (tasks.some((task) => task.code === "FEED") && amountG !== undefined && !foodBrand) problem("MISSING_FOOD_BRAND", ["feeding.foodBrand"], "已知投喂克数，请主人确认食物品牌；生成器不猜品牌。");
  const observePhoto = (trusted("specialRequirements") ?? []).find((text) => /观察.{0,8}(?:拍照|照片)/.test(text) && !/不用|无需|不需要|不要/.test(text));
  const observationTask = tasks.find((task) => task.code === "OBSERVE");
  const requestedPhotoAllowed = effectiveLimits(options).photos > photoCount(tasks);
  if (observePhoto && observationTask && enabled.has("PHOTO_CAPTURE") && requestedPhotoAllowed) {
    observationTask.evidenceRequirements.push("IN_APP_IMAGE"); observationTask.requiredEvidence.push("SINGLE");
    observationTask.checks?.push(check("OBSERVE-PHOTO", "PHOTO_CAPTURE", { role: "SINGLE", subject: "观察相关环境" }, "能说明已提交一张与观察任务对应的照片。"));
    observationTask.sources.push(source("request", "specialRequirements", observePhoto, request.requestId));
    observationTask.instruction += "按主人明确要求增加现场观察照片，避免打扰宠物。";
  }
  applyPhotoLimit(tasks, effectiveLimits(options).photos);
  if ((trusted("specialRequirements") ?? []).some((text) => /不要拍照|不拍照|禁止拍照/.test(text)) && tasks.some((task) => task.evidenceRequirements.some((kind) => /IMAGE/.test(kind)))) problem("EVIDENCE_PREFERENCE_CONFLICT", ["specialRequirements", "evidenceRequirements"], "禁止拍照与必需影像证据有冲突，请主人和服务方确认。");
  if (!provider || !providerCoversService(provider.serviceTypes, String(known.serviceType ?? "PET_HOME_VISIT"))) problem("PROVIDER_SERVICE_SCOPE", ["provider.serviceTypes"], "请确认服务方提供本次服务类型。");
  for (const task of tasks) if (provider && !provider.taskCodes.includes(task.code) && !["VENTILATE", "PICKUP"].includes(task.code)) problem("PROVIDER_TASK_SCOPE", [task.code, "provider.taskCodes"], `服务方未声明可执行${task.title}，请双方确认。`);
  const observe = tasks.find((task) => task.code === "OBSERVE");
  if (observe) for (const [field, prompt] of [["catCount", "档案中本次照护的猫有几只？"], ["color", `你看到的照护对象是什么${profile.colorWord}？`], ["breed", "档案中的照护对象是什么品种？"], ["name", "本次照护对象的名字是什么？"]] as const) {
    if (observe.verificationQuestions!.length >= 2) break;
    const answer = pet[field];
    if (typeof answer === "number" && !enabled.has("NUMBER_QUESTION") || typeof answer === "string" && !enabled.has("CHOICE_QUESTION")) continue;
    if (typeof answer === "number" || usable(answer)) observe.verificationQuestions!.push({ id: `verify-${field}`, prompt, kind: typeof answer === "number" ? "number" : "choice", ...(typeof answer === "string" ? { options: [answer, "未能确认"].filter((item, index, values) => values.indexOf(item) === index) } : {}), expectedAnswer: answer, expectedSource: { ...petSource(field, String(answer)), kind: "pet_profile", recordId: pet.petId } });
  }
  const draft = { orderId: input.order.orderId, version: input.nextVersion, schemaVersion: "1.0", serviceType: (isHomeVisitService(known.serviceType) ? known.serviceType : "PET_HOME_VISIT") as "PET_HOME_VISIT" | "CAT_HOME_VISIT", petId: pet.petId,
    visitWindow: { start, end }, ...(duration !== undefined ? { durationMinutes: duration } : {}), pricing: { budgetCents, offeredPriceCents, state: "SIMULATED" as const },
    ...(!cancellationConflict && ownerCancellationTerms && providerCancellationTerms && ownerCancellationTerms === providerCancellationTerms ? { cancellationTerms: ownerCancellationTerms } : {}),
    commercialTerms: { ownerCancellationTerms, providerCancellationTerms, ...(usable(provider?.pricingTerms) ? { providerPricingTerms: provider.pricingTerms } : {}) },
    tasks, specialInstructions: instructions, prohibitions,
    conflicts, omittedTasks, approval: { state: "PENDING_OWNER" as const, approvedBy: null, approvedAt: null },
  };
  return personalizedCareContractSchema.parse({ ...draft, contentHash: hashCareContract(draft) });
}


const speciesWord = (species: string | undefined) => normalizeSpecies(species) ?? "宠物";
/** 多只宠物时的任务标题：喂狗1（斑点）、换水1（斑点）、观察2（黑色）… */
function multiTitle(task: { code: string; title: string }, index: number, pet: { name: string; species?: string }): string {
  const base = task.code === "FEED" ? `喂${speciesWord(pet.species)}` : task.code === "WATER" ? "换水" : task.code === "OBSERVE" ? "观察" : task.title;
  return `${base}${index}（${pet.name}）`;
}
const petKey = (petId: string) => petId.slice(-8);
/** 协议里“宠物档案”一栏的要点：确认过的档案原样列出，随协议一起保存 */
function petFacts(pet: { color?: string; personality?: string; diet?: string; taboos?: string; healthNotes?: string; careNotes?: string }): string[] {
  const labels: Array<[keyof typeof pet, string]> = [["color", "毛色"], ["personality", "性格"], ["diet", "饮食"], ["taboos", "禁忌"], ["healthNotes", "健康"], ["careNotes", "照护提醒"]];
  return labels.flatMap(([key, label]) => (pet[key]?.trim() ? [`${label}：${pet[key]!.trim()}`] : [])).slice(0, 8);
}

/** 订单级冲突（价格、取消条款、时间窗口、需求字段来源）与宠物无关，多只宠物只列一次；其余冲突按宠物各列一条并标注名字。 */
const PET_LEVEL_CONFLICTS = new Set(["AMBIGUOUS_FEED_AMOUNT", "DIET_TABOO_CONFLICT", "FEED_AMOUNT_CONFLICT", "FEED_TASK_CONFLICT", "FOOD_BRAND_CONFLICT", "MEDICAL_REVIEW", "MISSING_FOOD_BRAND", "TASK_PREFERENCE_CONFLICT", "REQUIRED_TASK_CONFLICT", "UNSUPPORTED_SERVICE", "PROVIDER_TASK_SCOPE"]);
function mergeConflicts(drafts: PersonalizedCareContract[], pets: Array<{ petId: string; name: string }>): PersonalizedCareContract["conflicts"] {
  const seen = new Set<string>();
  return drafts.flatMap((draft, index) => (draft.conflicts ?? []).flatMap((item) => {
    if (PET_LEVEL_CONFLICTS.has(item.code)) return [{ ...item, code: `${item.code}@${petKey(pets[index].petId)}`, question: item.question.replace("待双方确认：", `待双方确认：（${pets[index].name}）`) }];
    const key = `${item.code}:${item.fields.join(",")}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [item];
  }));
}

/**
 * 一次发布、一份规划：每只宠物各生成一组任务（喂食、换水、清洁、观察），到场签到和终检签退共用；
 * 每组任务只读取这只宠物自己的档案（性格、饮食、禁忌），所以怕生的那只会多出“保持距离、不强行接触”。
 * 订单级的食物品牌、克数覆盖不适用于多只宠物，各用各的档案。
 */
export function buildCareContractTemplate(raw: unknown, options: CareContractGenerationOptions = {}): PersonalizedCareContract {
  const input = cleanInput(raw);
  const extras = input.extraPets ?? [];
  if (!extras.length) return buildSingleTemplate(input, options);
  const pets = [input.pet, ...extras];
  const known = { ...input.request.known };
  delete (known as Record<string, unknown>).feedingAmountG; delete (known as Record<string, unknown>).petIds;
  const request = { ...input.request, known, sourceSpans: input.request.sourceSpans.filter((span) => span.field !== "feedingAmountG" && span.field !== "petIds") };
  // 每只宠物按“单只宠物”的输入各生成一遍：订单、请求里的宠物与来源都换成这只宠物自己的
  // 疫苗、饮水等订单级细节的来源如果指向宠物档案，换成当前这只宠物（订单级内容对每只宠物都适用）
  const careDetailsFor = (pet: { petId: string }) => input.careDetails ? Object.fromEntries(Object.entries(input.careDetails).map(([key, detail]) => [key, detail && detail.source.kind === "pet_profile" ? { ...detail, source: { ...detail.source, recordId: pet.petId } } : detail])) : undefined;
  const drafts = pets.map((pet) => buildSingleTemplate({ ...input, pet, order: { ...input.order, petId: pet.petId }, extraPets: undefined,
    // 订单级的克数不适用于多只宠物（各用各的档案）；但主人在资料表里填的食物品牌，补给档案里没写品牌的宠物，否则这些宠物的“确认食物品牌”永远清不掉
    feedingOverride: input.feedingOverride?.foodBrand && !pet.feeding?.foodBrand ? { foodBrand: input.feedingOverride.foodBrand } : undefined, careDetails: careDetailsFor(pet),
    request: { ...request, known: { ...known, petId: pet.petId }, sourceSpans: request.sourceSpans.map((span) => span.field === "petId" ? { ...span, text: pet.name } : span) } }, options));
  const base = drafts[0];
  const boundary = (code: string) => base.tasks.find((task) => task.code === code)!;
  const perPet = drafts.flatMap((draft, index) => {
    const pet = pets[index]; const key = petKey(pet.petId);
    return draft.tasks.filter((task) => task.code !== "CHECKIN" && task.code !== "CHECKOUT").map((task) => ({
      ...task,
      title: multiTitle(task, index + 1, pet),
      instruction: task.instruction,
      subject: { petId: pet.petId, name: pet.name },
      ...(task.checks ? { checks: task.checks.map((check) => ({ ...check, id: `${check.id}@${key}` })) } : {}),
      ...(task.verificationQuestions ? { verificationQuestions: task.verificationQuestions.map((question) => ({ ...question, id: `${question.id}@${key}` })) } : {}),
    }));
  });
  const tag = (index: number, text: string) => `${pets[index].name}：${text}`;
  const merged = {
    ...base,
    tasks: [boundary("CHECKIN"), ...perPet, boundary("CHECKOUT")],
    pets: pets.map((pet, index) => ({ petId: pet.petId, name: pet.name, species: pet.species, details: petFacts(pet),
      highlights: drafts[index].specialInstructions.filter((item) => ["shy", "gut", "feed-amount", "taboos"].includes(item.id)).map((item) => item.text).slice(0, 3) })),
    specialInstructions: drafts.flatMap((draft, index) => draft.specialInstructions.map((item) => ({ ...item, id: `${petKey(pets[index].petId)}:${item.id}`, text: tag(index, item.text) }))),
    prohibitions: drafts.flatMap((draft, index) => (draft.prohibitions ?? []).map((item) => ({ ...item, id: `${petKey(pets[index].petId)}:${item.id}`, text: tag(index, item.text) }))),
    conflicts: mergeConflicts(drafts, pets),
    omittedTasks: [...new Map(drafts.flatMap((draft) => draft.omittedTasks ?? []).map((item) => [item.code, item])).values()],
  };
  // 任务总数、核验题总数在每只宠物内各自受限；整体哈希按合并后的内容计算
  const { contentHash: _ignored, ...content } = merged; void _ignored;
  return personalizedCareContractSchema.parse({ ...content, contentHash: hashCareContract(content) });
}

/** Shared check for A's draft write/edit boundary: expected answers must still match its authorized snapshot. */
export function validateCareContractSnapshot(rawDraft: unknown, rawInput: unknown): PersonalizedCareContract {
  const input = cleanInput(rawInput);
  const draft = personalizedCareContractSchema.parse(rawDraft);
  if (draft.orderId !== input.order.orderId || draft.petId !== input.pet.petId || draft.contentHash !== hashCareContract(draft)) throw new Error("CARE_CONTRACT_CONTENT_MISMATCH");
  const pets = [input.pet, ...(input.extraPets ?? [])];
  for (const task of draft.tasks) for (const question of task.verificationQuestions ?? []) {
    const field = question.expectedSource.field;
    const owner = pets.find((item) => item.petId === question.expectedSource.recordId);
    if (!owner || field !== "name" && field !== "color" && field !== "catCount" && field !== "breed" || question.expectedAnswer !== owner[field] || question.expectedSource.text !== String(owner[field])) throw new Error("CARE_QUESTION_SOURCE_MISMATCH");
  }
  return draft;
}

const modelOrderSchema = z.object({
  instructionIds: z.array(z.string().min(1)).max(100),
  questionIds: z.array(z.string().min(1)).max(2),
  checks: z.array(z.object({ taskCode: z.string().min(1), checks: z.array(capabilityCheckSchema).max(20) }).strict()).max(20).optional(),
}).strict();
function sameIds(actual: string[], expected: string[]): boolean { return actual.length === expected.length && new Set(actual).size === actual.length && expected.every((id) => actual.includes(id)); }
export async function generateCareContract(raw: unknown, adapter?: LlmAdapter, options: CareContractGenerationOptions = {}): Promise<CareContractResult> {
  const input = cleanInput(raw);
  const template = buildCareContractTemplate(input, options);
  if ((input.extraPets?.length ?? 0) > 0) return careContractResultSchema.parse({ draft: template, mode: "fake", modelAttempts: 0, fallbackReason: "MULTI_PET_RULES" });
  let model: LlmAdapter;
  try { model = adapter ?? createProductLlmAdapter(); } catch { return careContractResultSchema.parse({ draft: template, mode: "fake", modelAttempts: 0, fallbackReason: "MODEL_CONFIGURATION_ERROR" }); }
  if (model.mode === "fake") return careContractResultSchema.parse({ draft: template, mode: "fake", modelAttempts: 0, fallbackReason: model.fallbackReason ?? "FAKE_MODE" });
  const questions = template.tasks.flatMap((task) => task.verificationQuestions ?? []);
  const enabled = getEnabledCapabilities(options.capabilities);
  const previous = options.previousDraft === undefined ? undefined : redactModelText(JSON.stringify(options.previousDraft));
  const promptInputBase = {
    tasks: template.tasks.map(({ code, title: taskTitle, instruction, required, checks }) => ({ code, title: taskTitle, instruction: redactModelText(instruction), required, checks: checks ?? [] })),
    pet: authorizedPetForModel(input.pet),
    district: input.request.known.district,
    capabilities: capabilityPromptPayload(enabled),
    burdenLimits: effectiveLimits(options),
    ...(previous ? { previousDraft: previous } : {}),
    ...(options.ownerEdits ? { ownerEdits: redactModelText(options.ownerEdits) } : {}),
  };
  let retryHint: string | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await model.complete({ json: true, maxTokens: 1000, usage: { feature: "care_contract", userId: input.order.ownerId, orderId: template.orderId }, messages: [
        { role: "system", content: "你为待主人确认的照护协议排列已审核片段，并从已启用能力中为每个必做任务选择核验项。只输出JSON {instructionIds:string[],questionIds:string[],checks?:[{taskCode:string,checks:[{id,capability,params,objective,explanation,expect?}]}]}，每个提供的ID恰好出现一次，不增加或删除任务。核验项只能使用已启用能力，说明每项能说明什么；不得编造事实、任务、证据、诊断、药物建议、价格或确认。地址、电话、门锁信息不得出现在输出。" },
        { role: "user", content: JSON.stringify({ instructions: template.specialInstructions.map(({ id, text }) => ({ id, text: redactModelText(text) })), questions: questions.map(({ id, prompt }) => ({ id, prompt: redactModelText(prompt) })), ...promptInputBase, ...(retryHint ? { previousValidationErrors: retryHint } : {}) }) },
      ] });
      if (result.mode !== "real" || result.finishReason !== "stop" || result.toolCalls.length) throw new Error("INCOMPLETE_MODEL_RESULT");
      const ordered = modelOrderSchema.parse(JSON.parse(result.content ?? "null"));
      if (!sameIds(ordered.instructionIds, template.specialInstructions.map((item) => item.id)) || !sameIds(ordered.questionIds, questions.map((item) => item.id))) throw new Error("INVALID_SELECTION");
      const draft = structuredClone(template);
      draft.specialInstructions = ordered.instructionIds.map((id) => template.specialInstructions.find((item) => item.id === id)!);
      for (const task of draft.tasks) if (task.verificationQuestions?.length) task.verificationQuestions.sort((a, b) => ordered.questionIds.indexOf(a.id) - ordered.questionIds.indexOf(b.id));
      if (ordered.checks) draft.tasks = buildModelChecks(ordered.checks, draft);
      const validation = validateCareContractCapabilities(draft, input, options);
      if (!validation.ok) throw new Error(`CAPABILITY_VALIDATION_FAILED:${validation.errors.join(",")}`);
      draft.contentHash = hashCareContract(validation.draft);
      return careContractResultSchema.parse({ draft: validation.draft, mode: "real", modelAttempts: attempt });
    } catch (error) {
      // Give the single retry a fixed, non-sensitive reason. Never echo model
      // output, request text or upstream errors into the next prompt.
      retryHint = error instanceof Error && /^(?:CAPABILITY_|INVALID_SELECTION|INCOMPLETE_MODEL_RESULT)/.test(error.message)
        ? error.message.slice(0, 500)
        : "MODEL_OUTPUT_INVALID";
    }
  }
  return careContractResultSchema.parse({ draft: template, mode: "fake", modelAttempts: 2, fallbackReason: "MODEL_INVALID_AFTER_RETRY" });
}

/** Called by A only for an authenticated owner's edit. New version, never mutate an existing contract. */
export function reviseCareQuestions(rawDraft: unknown, rawEdits: unknown, nextVersion: number): PersonalizedCareContract {
  const original = personalizedCareContractSchema.parse(rawDraft);
  const edits = z.array(z.object({ id: z.string().min(1), remove: z.boolean().optional(), prompt: z.string().min(1).max(200).optional(), options: z.array(z.string().min(1).max(200)).min(2).max(10).optional() }).strict()).max(2).parse(rawEdits);
  if (!Number.isInteger(nextVersion) || nextVersion <= original.version || new Set(edits.map((edit) => edit.id)).size !== edits.length) throw new Error("CARE_QUESTION_EDIT_INVALID");
  const revised = structuredClone(original);
  for (const edit of edits) {
    const task = revised.tasks.find((item) => item.verificationQuestions?.some((question) => question.id === edit.id));
    if (!task) throw new Error("CARE_QUESTION_EDIT_UNKNOWN");
    if (edit.remove) task.verificationQuestions = task.verificationQuestions!.filter((question) => question.id !== edit.id);
    else {
      const question = task.verificationQuestions!.find((item) => item.id === edit.id)!;
      if (edit.prompt) { if (sanitizeConversationText(edit.prompt) !== edit.prompt || medical.test(edit.prompt)) throw new Error("CARE_QUESTION_EDIT_INVALID"); question.prompt = edit.prompt; }
      if (edit.options) { if (edit.options.some((option) => sanitizeConversationText(option) !== option || medical.test(option))) throw new Error("CARE_QUESTION_EDIT_INVALID"); question.options = edit.options; }
    }
  }
  revised.version = nextVersion;
  revised.contentHash = hashCareContract(revised);
  return personalizedCareContractSchema.parse(revised);
}
