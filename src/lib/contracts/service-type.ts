import { z } from "zod";

/**
 * 宠物上门基础照护：任何家养宠物共用喂食/换水/清洁/拍照框架，按物种调整模板（见 care-contract.ts）。
 * CAT_HOME_VISIT 是 2026-11-15 之前写入的旧值，继续被接受，不做数据迁移。
 */
export const serviceTypeSchema = z.enum(["PET_HOME_VISIT", "CAT_HOME_VISIT"]);
export type HomeVisitServiceType = z.infer<typeof serviceTypeSchema>;
export const CANONICAL_SERVICE_TYPE = "PET_HOME_VISIT" as const;
export const isHomeVisitService = (value: unknown): value is HomeVisitServiceType => serviceTypeSchema.safeParse(value).success;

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
export function providerCoversSpecies(providerSpecies: readonly string[], petSpecies: string): boolean {
  const target = normalizeSpecies(petSpecies);
  return providerSpecies.some((item) => normalizeSpecies(item) === target);
}
export const supportedSpeciesSchema = z.string().trim().min(1).max(20);

/** 服务方声明的类型是否覆盖订单类型；旧值 CAT_HOME_VISIT 与 PET_HOME_VISIT 视为同一类服务。 */
export function providerCoversService(providerTypes: readonly string[], orderType: string): boolean {
  if (providerTypes.includes(orderType)) return true;
  return isHomeVisitService(orderType) && providerTypes.some(isHomeVisitService);
}
