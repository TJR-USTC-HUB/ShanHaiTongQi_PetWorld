import { z } from "zod";

/**
 * 宠物上门基础照护：任何家养宠物共用喂食/换水/清洁/拍照框架，按物种调整模板（见 care-contract.ts）。
 * CAT_HOME_VISIT 是 2026-11-15 之前写入的旧值，继续被接受，不做数据迁移。
 */
/**
 * 三类服务（2026-11-15 起）：
 *  - PET_HOME_VISIT 上门喂养照护（喂食、换水、清洁、观察）；CAT_HOME_VISIT 是旧值，等同它。
 *  - PET_GROOMING 洗护美容（洗澡、美容造型、剪毛）：服务前后各拍照，由 AI 对比差别。
 *  - DOG_WALKING 遛狗：宠托师遛狗全程实时定位，按轨迹核对时长和距离。
 */
export const serviceTypeSchema = z.enum(["PET_HOME_VISIT", "CAT_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"]);
export type HomeVisitServiceType = z.infer<typeof serviceTypeSchema>;
export const CANONICAL_SERVICE_TYPE = "PET_HOME_VISIT" as const;
/** 平台支持的任一服务（原名 isHomeVisitService 的含义；保留旧函数名在下面）。 */
export const isSupportedService = (value: unknown): value is HomeVisitServiceType => serviceTypeSchema.safeParse(value).success;
export const isHomeVisitService = isSupportedService;
export const isPlainHomeVisit = (value: unknown): boolean => value === "PET_HOME_VISIT" || value === "CAT_HOME_VISIT";
export const SERVICE_LABELS: Record<HomeVisitServiceType, string> = { PET_HOME_VISIT: "宠物上门照护", CAT_HOME_VISIT: "宠物上门照护", PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗" };

/** 洗护美容的服务项目：洗澡、美容造型、剪毛、剪指甲、梳毛。 */
export type GroomingItem = "洗澡" | "美容造型" | "剪毛" | "剪指甲" | "梳毛";
const groomingPatterns: Array<[GroomingItem, RegExp]> = [
  ["洗澡", /洗澡|洗护|沐浴|洗个澡/], ["美容造型", /美容|造型|修剪造型|修毛/], ["剪毛", /剪毛|剃毛|推毛|剃光/], ["剪指甲", /剪指甲|修甲/], ["梳毛", /梳毛|梳理毛|去浮毛/],
];
export function detectGroomingItems(text: string): GroomingItem[] {
  const items = groomingPatterns.filter(([, pattern]) => pattern.test(text)).map(([item]) => item);
  return items.length ? items : /洗护|美容/.test(text) ? ["洗澡"] : items;
}
/** 从一句话判断想要哪类服务；都不是时返回 undefined（交给上层按“喂养照护”默认）。 */
export function detectServiceType(text: string): "PET_GROOMING" | "DOG_WALKING" | undefined {
  if (/遛狗|溜狗|遛一?下.{0,4}狗|带.{0,6}(?:狗|它|他|她).{0,4}(?:散步|遛|出去(?:走|玩))/.test(text)) return "DOG_WALKING";
  if (/洗澡|洗护|美容|剪毛|剃毛|推毛|剪指甲|修剪|造型|梳毛|沐浴/.test(text)) return "PET_GROOMING";
  return undefined;
}

/** 物种不设白名单：任何宠物都可以建档和下单；已知类别用专门模板，其余走通用模板。 */
export type SpeciesKind = "cat" | "dog" | "bird" | "fish" | "small" | "other";
const speciesRules: Array<{ canonical: string; kind: SpeciesKind; pattern: RegExp }> = [
  { canonical: "猫", kind: "cat", pattern: /^(?:猫|猫咪|小猫|家猫)$/ },
  { canonical: "狗", kind: "dog", pattern: /^(?:狗|狗狗|犬|小狗|家犬)$/ },
  { canonical: "鸟", kind: "bird", pattern: /鸟|鹦鹉|文鸟|金丝雀|玄凤|牡丹|八哥|鸽|雀/ },
  { canonical: "鱼", kind: "fish", pattern: /鱼|锦鲤|金鱼|龙鱼|斗鱼/ },
  { canonical: "兔", kind: "small", pattern: /^(?:兔|兔子|兔兔|垂耳兔)$/ },
  { canonical: "仓鼠", kind: "small", pattern: /仓鼠/ },
  { canonical: "豚鼠", kind: "small", pattern: /豚鼠|荷兰猪/ },
  { canonical: "龙猫", kind: "small", pattern: /龙猫/ },
];
export type PetSpecies = string;
export function normalizeSpecies(value: string | null | undefined): PetSpecies | undefined {
  const text = (value ?? "").trim();
  if (!text || text.length > 20) return undefined;
  return speciesRules.find((rule) => rule.pattern.test(text))?.canonical ?? text;
}
export function speciesKind(value: string | null | undefined): SpeciesKind {
  const text = (value ?? "").trim();
  return speciesRules.find((rule) => rule.pattern.test(text))?.kind ?? "other";
}
/** 服务方声明的物种是否覆盖宠物物种（同义词等价，如 猫咪=猫）。 */
/** 服务方写“全部/所有/任意/全能”表示不限物种（演示用的全能宠托师）。 */
export const ALL_SPECIES = /^(?:全部|所有|任意|全能)/;
export function providerCoversSpecies(providerSpecies: readonly string[], petSpecies: string): boolean {
  if (providerSpecies.some((item) => ALL_SPECIES.test(item.trim()))) return true;
  const target = normalizeSpecies(petSpecies);
  return providerSpecies.some((item) => normalizeSpecies(item) === target);
}
export const supportedSpeciesSchema = z.string().trim().min(1).max(20);

/** 服务方声明的类型是否覆盖订单类型；旧值 CAT_HOME_VISIT 与 PET_HOME_VISIT 视为同一类服务。 */
export function providerCoversService(providerTypes: readonly string[], orderType: string): boolean {
  if (providerTypes.includes(orderType)) return true;
  return isPlainHomeVisit(orderType) && providerTypes.some(isPlainHomeVisit);
}
