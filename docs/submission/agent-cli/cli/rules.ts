import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 主人规则库：主人“不通过”时写下的理由会保存下来，下一次同类任务的 AI 审核会带上它们。
 * 保存在 ~/.shanhai-agent/（可用 SHANHAI_AGENT_HOME 改位置）。只存任务描述和理由文字，不存照片。
 */
export type OwnerRule = { task: string; reason: string; aiVerdict: string; createdAt: string };
const home = () => process.env.SHANHAI_AGENT_HOME ?? path.join(os.homedir(), ".shanhai-agent");
const file = () => path.join(home(), "owner-rules.json");

export function loadRules(): OwnerRule[] {
  try { return existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as OwnerRule[]) : []; } catch { return []; }
}
export function saveRule(rule: OwnerRule) {
  mkdirSync(home(), { recursive: true });
  writeFileSync(file(), JSON.stringify([...loadRules(), rule].slice(-200), null, 2));
}
export function clearRules() { mkdirSync(home(), { recursive: true }); writeFileSync(file(), "[]"); }
export function logReview(entry: Record<string, unknown>) {
  mkdirSync(home(), { recursive: true });
  appendFileSync(path.join(home(), "reviews.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}
/** 和这次任务相关的规则：任务描述有 2 个以上相同的连续汉字，或整体互相包含。最近的优先，最多 6 条。 */
export function rulesFor(task: string): OwnerRule[] {
  const grams = (text: string) => { const clean = text.replace(/\s+/g, ""); return new Set(Array.from({ length: Math.max(0, clean.length - 1) }, (_, index) => clean.slice(index, index + 2))); };
  const mine = grams(task);
  return loadRules().filter((rule) => rule.task.includes(task) || task.includes(rule.task) || [...grams(rule.task)].some((gram) => mine.has(gram))).slice(-6).reverse();
}
export const rulesPath = file;
