import { z } from "zod";
import { redactAgentValue, redactAgentText } from "@/server/agent/coordinator";
import { type LlmAdapter, type LlmUsageContext } from "./llm";
import { createProductLlmAdapter } from "./usage-store";
import { sanitizeConversationText } from "./conversation-extractor";

const modeSchema = z.enum(["model", "rule"]);
const observationModelSchema = z.object({
  findings: z.array(z.string().min(1).max(160)).max(5),
  mentionsRisk: z.boolean(),
  mentionsAmountConflict: z.boolean(),
}).strict();
export const observationInterpretationSchema = observationModelSchema.extend({ mode: modeSchema, fallbackReason: z.string().min(1).optional() }).strict();
export type ObservationInterpretation = z.infer<typeof observationInterpretationSchema>;

const exceptionModelSchema = z.object({
  action: z.enum(["OPEN_ISSUE", "REQUEST_EVIDENCE", "RECHECK", "HUMAN_REVIEW"]),
  instruction: z.string().min(1).max(240),
}).strict();
export const exceptionDecisionSchema = exceptionModelSchema.extend({ mode: modeSchema, fallbackReason: z.string().min(1).optional() }).strict();
export type ExceptionDecision = z.infer<typeof exceptionDecisionSchema>;

const reportModelSchema = z.object({ summary: z.string().min(1).max(120) }).strict();
export const reportSummarySchema = reportModelSchema.extend({ mode: modeSchema, fallbackReason: z.string().min(1).optional() }).strict();
export type ReportSummary = z.infer<typeof reportSummarySchema>;

const forbiddenSummary = /全部核验通过|已验证入户|可信度|\d+\s*%/;

function safeText(value: unknown): string {
  return sanitizeConversationText(redactAgentText(String(value ?? ""))).slice(0, 2_000);
}

function ruleObservation(observation: string | undefined, expectedAmountG?: number): ObservationInterpretation {
  const text = safeText(observation);
  const findings: string[] = [];
  const mentionsRisk = /呕吐|出血|呼吸困难|受伤|失联|事故/.test(text);
  if (mentionsRisk) findings.push("观察文字包含高风险描述，需要人工确认");
  const amount = text.match(/(?:实际|填报|喂食|投喂)\D{0,8}(\d+(?:\.\d+)?)\s*(?:克|g)/i);
  const mentionsAmountConflict = expectedAmountG !== undefined && amount !== null && Number(amount[1]) !== expectedAmountG;
  if (mentionsAmountConflict) findings.push(`观察文字中的投喂量与协议 ${expectedAmountG}g 不一致`);
  if (!findings.length) findings.push("未发现可由文字单独确认的异常");
  return { mode: "rule", findings, mentionsRisk, mentionsAmountConflict };
}

async function jsonCall<T>(input: {
  adapter?: LlmAdapter;
  feature: string;
  usage?: Omit<LlmUsageContext, "feature">;
  system: string;
  payload: unknown;
  schema: z.ZodType<T>;
  fallback: (reason: string) => T;
  maxTokens: number;
}): Promise<{ value: T; mode: "model" | "rule"; fallbackReason?: string }> {
  let adapter: LlmAdapter;
  try { adapter = input.adapter ?? createProductLlmAdapter(); }
  catch { return { value: input.fallback("MODEL_CONFIGURATION_ERROR"), mode: "rule", fallbackReason: "MODEL_CONFIGURATION_ERROR" }; }
  if (adapter.mode === "fake") return { value: input.fallback(adapter.fallbackReason ?? "FAKE_MODE"), mode: "rule", fallbackReason: adapter.fallbackReason ?? "FAKE_MODE" };
  let reason = "MODEL_OUTPUT_UNAVAILABLE";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await adapter.complete({
        json: true,
        maxTokens: input.maxTokens,
        usage: { feature: input.feature, ...(input.usage ?? {}) },
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: JSON.stringify(redactAgentValue(input.payload)) },
        ],
      });
      if (result.mode !== "real" || result.toolCalls.length || result.finishReason !== "stop" || !result.content?.trim()) throw new Error("MODEL_EMPTY_OUTPUT");
      const parsed = input.schema.safeParse(JSON.parse(result.content));
      if (!parsed.success) throw new Error("MODEL_SCHEMA_INVALID");
      return { value: parsed.data, mode: "model" };
    } catch (error) { reason = error instanceof Error && /^MODEL_|^LLM_/.test(error.message) ? error.message : "MODEL_OUTPUT_UNAVAILABLE"; }
  }
  return { value: input.fallback(reason), mode: "rule", fallbackReason: reason };
}

/** Model may add findings only. The caller keeps deterministic state transitions authoritative. */
export async function interpretObservation(input: {
  observation?: string;
  expectedAmountG?: number;
  adapter?: LlmAdapter;
  usage?: Omit<LlmUsageContext, "feature">;
}): Promise<ObservationInterpretation> {
  const fallback = () => ruleObservation(input.observation, input.expectedAmountG);
  const result = await jsonCall({
    adapter: input.adapter,
    feature: "fulfillment_observation",
    usage: input.usage,
    maxTokens: 260,
    system: "只理解服务者观察文字，不做医疗诊断，不改变履约结论。返回 JSON {findings:string[],mentionsRisk:boolean,mentionsAmountConflict:boolean}。只能引用输入文字或协议数值。",
    payload: { observation: safeText(input.observation), expectedAmountG: input.expectedAmountG },
    schema: observationModelSchema,
    fallback,
  });
  const deterministic = fallback();
  // The model may add a textual finding, but it cannot turn a clean piece of
  // text into a safety or numeric conclusion. Those two flags are the
  // deterministic rule boundary consumed by fulfillment state transitions;
  // this also prevents a model false positive such as treating “吃完了” as a
  // medical concern.
  const value = {
    ...result.value,
    mentionsRisk: deterministic.mentionsRisk,
    mentionsAmountConflict: deterministic.mentionsAmountConflict,
    findings: [...new Set([...deterministic.findings, ...result.value.findings])].slice(0, 5),
  };
  return observationInterpretationSchema.parse({ ...value, mode: result.mode, ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}) });
}

export async function chooseExceptionAction(input: {
  issueType: string;
  reason: string;
  taskId?: string;
  adapter?: LlmAdapter;
  usage?: Omit<LlmUsageContext, "feature">;
}): Promise<ExceptionDecision> {
  const fallback = (reason: string): ExceptionDecision => ({ action: /高风险|呕吐|受伤|事故|失联/.test(input.reason) ? "HUMAN_REVIEW" : "REQUEST_EVIDENCE", instruction: input.reason.slice(0, 240), mode: "rule", fallbackReason: reason });
  const result = await jsonCall({
    adapter: input.adapter,
    feature: "fulfillment_exception",
    usage: input.usage,
    maxTokens: 260,
    system: "从 OPEN_ISSUE、REQUEST_EVIDENCE、RECHECK、HUMAN_REVIEW 中选择下一步并写给服务者的补证说明。不得执行工具、改变状态、诊断或泄露隐私。只返回 JSON {action,instruction}。高风险只能选择 HUMAN_REVIEW。",
    payload: { issueType: input.issueType, reason: safeText(input.reason), taskId: input.taskId },
    schema: exceptionModelSchema,
    fallback,
  });
  if (/高风险|呕吐|受伤|事故|失联/.test(input.reason) && result.value.action !== "HUMAN_REVIEW") return fallback("MODEL_HIGH_RISK_OVERRIDDEN");
  return exceptionDecisionSchema.parse({ ...result.value, mode: result.mode, ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}) });
}

export async function generateReportSummary(input: {
  items: Array<{ taskId: string; fulfillmentState: string; note?: string; issueCount: number }>;
  adapter?: LlmAdapter;
  usage?: Omit<LlmUsageContext, "feature">;
}): Promise<ReportSummary> {
  const rule = (): string => {
    const unresolved = input.items.filter((item) => item.issueCount > 0 || item.fulfillmentState !== "EVIDENCE_SUPPORTED").length;
    return unresolved ? `报告包含 ${unresolved} 项待人工处理或补证记录。` : `报告已记录 ${input.items.length} 项任务的证据与核验结果。`;
  };
  const fallback = (reason: string): ReportSummary => ({ summary: rule(), mode: "rule", fallbackReason: reason });
  const result = await jsonCall({
    adapter: input.adapter,
    feature: "fulfillment_report_summary",
    usage: input.usage,
    maxTokens: 180,
    system: "根据提供的核验记录写不超过120字的报告摘要，只能引用这些记录。存在待处理工单或无法自动判断时必须明说。禁止出现全部核验通过、已验证入户、可信度和百分比。只返回 JSON {summary:string}。",
    payload: { items: input.items.map((item) => ({ taskId: item.taskId, fulfillmentState: item.fulfillmentState, note: item.note, issueCount: item.issueCount })) },
    schema: reportModelSchema,
    fallback,
  });
  if (forbiddenSummary.test(result.value.summary) || result.value.summary.length > 120) return fallback("MODEL_SUMMARY_POLICY_REJECTED");
  return reportSummarySchema.parse({ ...result.value, mode: result.mode, ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}) });
}
