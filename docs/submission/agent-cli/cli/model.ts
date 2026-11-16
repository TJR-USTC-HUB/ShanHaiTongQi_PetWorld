import { createLlmAdapter, type LlmAdapter } from "../src/server/ai/llm";

/**
 * 模型接入：和主项目同一套适配器（config/llm.json 路由，密钥只在 .env，从不打印）。
 * 没有密钥时自动用离线规则（fake），功能仍可演示但视觉审核需要真实模型。
 * 命令行不连数据库：不记录用量、不做额度检查。
 */
export function loadEnv() {
  try { (process as unknown as { loadEnvFile?: (path?: string) => void }).loadEnvFile?.(".env"); } catch { /* 没有 .env 就用离线规则 */ }
  process.env.VISION_VERIFY ??= "on";
}
let text: LlmAdapter | undefined;
export const textModel = (): LlmAdapter => (text ??= createLlmAdapter({ purpose: "text" }));
export const modelLabel = () => { const adapter = textModel(); return adapter.mode === "real" ? `真实模型（${adapter.model}）` : "离线规则（没有配置模型密钥）"; };

/** 让文字模型只返回 JSON；失败或离线返回 undefined，调用方走规则兜底。 */
export async function askJson<T>(system: string, user: unknown, validate: (value: unknown) => T | undefined, maxTokens = 700): Promise<T | undefined> {
  const adapter = textModel();
  if (adapter.mode !== "real") return undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const completion = await adapter.complete({ json: true, maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify(user) }] });
      if (completion.mode !== "real" || completion.fallback || !completion.content?.trim()) return undefined;
      const body = completion.content.replace(/```(?:json)?/gi, "").trim();
      const start = body.indexOf("{"), end = body.lastIndexOf("}");
      const parsed = validate(JSON.parse(start >= 0 ? body.slice(start, end + 1) : body));
      if (parsed !== undefined) return parsed;
    } catch { /* 再试一次 */ }
  }
  return undefined;
}
/** 药物剂量、诊断类的话一律不要（AGENTS.md 禁止项）。 */
export const forbiddenAdvice = /毫克|mg\b|毫升|ml\b|剂量|诊断为|患有|建议(?:吃药|服药|用药)|应该(?:吃|服)/i;
