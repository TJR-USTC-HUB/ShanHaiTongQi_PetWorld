import { z } from "zod";

export const stageSchema = z.enum(["intake-planning", "verification", "summary"]);
export type AgentStage = z.infer<typeof stageSchema>;
export const toolKindSchema = z.enum(["INTERACTION", "READ", "DRAFT_WRITE"]);
export type AgentToolKind = z.infer<typeof toolKindSchema>;
export const audienceSchema = z.enum(["OWNER", "SITTER"]);
export type AgentAudience = z.infer<typeof audienceSchema>;
const id = z.string().min(1).max(200);
const text = z.string().trim().min(1).max(2_000);
const orderInput = z.object({ orderId: id }).strict();
const inputRequiredSchema = z.object({
  resultType: z.literal("input_required"),
  inputRequests: z.record(z.object({
    method: z.literal("elicitation/create"),
    params: z.object({ mode: z.literal("form"), message: text, requestedSchema: z.record(z.unknown()) }).strict(),
  }).strict()),
  requestState: id,
}).strict();
const interactionOutput = z.object({
  interactionId: id,
  status: z.enum(["PENDING", "ACCEPTED", "DECLINED", "CANCELLED", "EXPIRED"]),
  expiresAt: z.string().datetime({ offset: true }).optional(),
  result: z.record(z.unknown()).optional(),
  /** MCP multi-round-trip shape returned while the interaction is pending. */
  inputRequired: inputRequiredSchema.optional(),
}).strict();
const capabilitiesOutput = z.object({ capabilities: z.array(z.object({ code: id, enabled: z.boolean(), canEstablish: z.array(text).max(10), cannotEstablish: z.array(text).max(10), burden: text.optional() }).strict()) }).strict();

export type AgentToolDefinition<I extends z.ZodTypeAny = z.ZodTypeAny, O extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  input: I;
  output: O;
  kind: AgentToolKind;
  stages: AgentStage[];
  audiences: AgentAudience[];
  fallback: string;
};

function schemaToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    return schemaToJsonSchema(schema instanceof z.ZodDefault ? schema.removeDefault() : schema.unwrap());
  }
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodTypeAny>;
    return {
      type: "object",
      properties: Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, schemaToJsonSchema(value)])),
      required: Object.entries(shape).filter(([, value]) => !value.isOptional()).map(([key]) => key),
      additionalProperties: false,
    };
  }
  if (schema instanceof z.ZodArray) return { type: "array", items: schemaToJsonSchema(schema.element) };
  if (schema instanceof z.ZodEnum) return { type: "string", enum: schema.options };
  if (schema instanceof z.ZodLiteral) return { const: schema.value, type: typeof schema.value };
  if (schema instanceof z.ZodNumber) return { type: schema.isInt ? "integer" : "number" };
  if (schema instanceof z.ZodBoolean) return { type: "boolean" };
  if (schema instanceof z.ZodString) return { type: "string" };
  if (schema instanceof z.ZodRecord) return { type: "object", additionalProperties: schemaToJsonSchema(schema.valueSchema) };
  return { type: "object" };
}

function define<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(definition: Omit<AgentToolDefinition<I, O>, "inputSchema" | "outputSchema">): AgentToolDefinition<I, O> {
  return { ...definition, inputSchema: schemaToJsonSchema(definition.input), outputSchema: schemaToJsonSchema(definition.output) };
}

const question = z.object({ id, type: z.enum(["text", "choice", "number"]), question: text, reason: text, options: z.array(text).max(10).optional() }).strict();
const interactionInput = orderInput.extend({ audience: audienceSchema, questions: z.array(question).min(1).max(2) }).strict();
const locationInput = orderInput.extend({ audience: audienceSchema, purpose: z.enum(["SELECT_ADDRESS", "DEPART", "ARRIVE", "LEAVE"]) }).strict();
const photoInput = orderInput.extend({ taskId: id, checkId: id, evidenceRole: z.enum(["BEFORE", "AFTER", "SINGLE"]), instruction: text, audience: z.literal("SITTER") }).strict();

export const agentToolRegistry = {
  ask_user: define({ name: "ask_user", title: "向用户提问", description: "一次向主人或宠托师提出最多两个必要问题。", input: interactionInput, output: interactionOutput, kind: "INTERACTION", stages: ["intake-planning", "verification"], audiences: ["OWNER", "SITTER"], fallback: "按重要性生成一条规则追问并暂停阶段。" }),
  request_location: define({ name: "request_location", title: "请求定位", description: "请求一次选址、出发、到达或离开定位；返回脱敏的客观状态。", input: locationInput, output: interactionOutput, kind: "INTERACTION", stages: ["intake-planning", "verification"], audiences: ["OWNER", "SITTER"], fallback: "转人工确认，不猜测坐标。" }),
  request_photo: define({ name: "request_photo", title: "请求拍照", description: "要求宠托师为协议审核点现拍或补拍。", input: photoInput, output: interactionOutput, kind: "INTERACTION", stages: ["verification"], audiences: ["SITTER"], fallback: "开工单并通知补证。" }),
  select_address: define({ name: "select_address", title: "选择服务地点", description: "让主人选择已存地址或新增一个服务地点。", input: orderInput.extend({ audience: z.literal("OWNER") }).strict(), output: interactionOutput, kind: "INTERACTION", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "要求主人手动补充区级地点。" }),
  confirm_requirements: define({ name: "confirm_requirements", title: "确认需求", description: "把已收集的需求槽展示给主人确认。", input: orderInput.extend({ audience: z.literal("OWNER"), slots: z.record(z.unknown()) }).strict(), output: interactionOutput, kind: "INTERACTION", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "保留需求草稿，等待主人确认。" }),

  get_pet_profile: define({ name: "get_pet_profile", title: "读取宠物档案", description: "读取获得授权的最小宠物档案字段。", input: orderInput, output: z.object({ petId: id, name: text, species: text, fields: z.record(z.string()) }).strict(), kind: "READ", stages: ["intake-planning", "verification", "summary"], audiences: ["OWNER", "SITTER"], fallback: "使用已有授权快照。" }),
  list_saved_addresses: define({ name: "list_saved_addresses", title: "读取脱敏地址", description: "列出主人已保存的脱敏地址，仅含标签和区。", input: orderInput, output: z.object({ addresses: z.array(z.object({ addressId: id, label: text, district: text, withinRange: z.boolean().optional() }).strict()) }).strict(), kind: "READ", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "请求主人手动选择区级地点。" }),
  get_requirement_slots: define({ name: "get_requirement_slots", title: "读取需求槽", description: "读取已收集、来源和缺失字段。", input: orderInput, output: z.object({ known: z.record(z.unknown()), missing: z.array(id), asked: z.array(id) }).strict(), kind: "READ", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "从订单原始需求读取并逐项追问。" }),
  list_capabilities: define({ name: "list_capabilities", title: "读取能力注册表", description: "读取当前启用的采集和核验能力及其边界。", input: orderInput, output: capabilitiesOutput, kind: "READ", stages: ["intake-planning", "verification"], audiences: ["OWNER", "SITTER"], fallback: "使用确定性能力清单。" }),
  check_service_range: define({ name: "check_service_range", title: "检查服务范围", description: "返回距离档位和范围结论，不返回原始坐标。", input: orderInput, output: z.object({ withinRange: z.boolean(), distanceTier: z.string(), precisionLevel: z.string() }).strict(), kind: "READ", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "范围不明时转人工，不自动匹配。" }),
  get_plan_checks: define({ name: "get_plan_checks", title: "读取协议审核点", description: "读取当前确认协议中每个任务的审核点。", input: orderInput, output: z.object({ contractVersion: z.number().int().positive(), checks: z.array(z.object({ taskId: id, checkId: id, type: id, expectation: text }).strict()) }).strict(), kind: "READ", stages: ["verification", "summary"], audiences: ["OWNER", "SITTER"], fallback: "只使用后端已保存的审核点。" }),
  get_submission: define({ name: "get_submission", title: "读取任务提交", description: "读取当前任务脱敏后的提交材料和客观检查。", input: orderInput.extend({ taskId: id }).strict(), output: z.object({ taskId: id, evidenceIds: z.array(id), evidences: z.array(z.object({ evidenceId: id, role: z.string(), shotAt: z.string() }).strict()).optional(), requiredRoles: z.array(z.string()).optional(), missingRoles: z.array(z.string()).optional(), values: z.record(z.unknown()), objectiveFindings: z.array(text) }).strict(), kind: "READ", stages: ["verification"], audiences: ["SITTER"], fallback: "使用规则核验结果。" }),
  get_check_history: define({ name: "get_check_history", title: "读取核验历史", description: "读取审核点的带版本核验记录。", input: orderInput.extend({ taskId: id, checkId: id }).strict(), output: z.object({ records: z.array(z.object({ verificationId: id, version: z.number().int().positive(), conclusion: text }).strict()) }).strict(), kind: "READ", stages: ["verification", "summary"], audiences: ["OWNER", "SITTER"], fallback: "使用最新确定性核验记录。" }),
  get_fact_table: define({ name: "get_fact_table", title: "读取完成事实表", description: "读取订单事实表中的任务、审核点、定位、补证和异常。", input: orderInput, output: z.object({ taskCount: z.number().int().nonnegative(), completedTaskCount: z.number().int().nonnegative(), facts: z.array(z.object({ taskId: id, checkId: id.optional(), conclusion: text }).strict()) }).strict(), kind: "READ", stages: ["summary"], audiences: ["OWNER", "SITTER"], fallback: "使用数据库事实表生成模板摘要。" }),

  save_requirement_slots: define({ name: "save_requirement_slots", title: "保存需求草稿", description: "保存带来源的需求槽草稿，不创建订单也不改变订单状态。", input: orderInput.extend({ slots: z.record(z.unknown()), missing: z.array(id), questions: z.array(text).max(2) }).strict(), output: z.object({ saved: z.literal(true), memoryVersion: z.number().int().positive() }).strict(), kind: "DRAFT_WRITE", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "保留当前需求槽，下一轮继续追问。" }),
  propose_contract_draft: define({ name: "propose_contract_draft", title: "提出协议草案", description: "保存 AI 协议草案，必须由主人另行确认后才能执行。", input: orderInput.extend({ contractVersion: z.number().int().positive(), draft: z.record(z.unknown()) }).strict(), output: z.object({ contractId: id, version: z.number().int().positive(), saved: z.literal(true), mode: z.enum(["model", "rule"]) }).strict(), kind: "DRAFT_WRITE", stages: ["intake-planning"], audiences: ["OWNER"], fallback: "使用后端标准模板并标注规则方案。" }),
  record_check_result: define({ name: "record_check_result", title: "记录核验草稿", description: "记录审核点的 AI 发现；最终履约状态仍由确定性后端合成。", input: orderInput.extend({ taskId: id, checkId: id, contractVersion: z.number().int().positive(), finding: text, recommendedAction: z.enum(["REQUEST_RESUBMISSION", "HUMAN_REVIEW", "ACCEPT"]) }).strict(), output: z.object({ saved: z.literal(true), verificationId: id, version: z.number().int().positive() }).strict(), kind: "DRAFT_WRITE", stages: ["verification"], audiences: ["SITTER"], fallback: "只保存规则核验结果。" }),
  open_issue: define({ name: "open_issue", title: "开工单", description: "针对缺证或矛盾开一张可追踪工单。", input: orderInput.extend({ taskId: id.optional(), type: id, reason: text, traceId: id, idempotencyKey: id.optional() }).strict(), output: z.object({ issueId: id, status: z.enum(["OPEN", "WAITING_RESUBMISSION", "HUMAN_REVIEW"]) }).strict(), kind: "DRAFT_WRITE", stages: ["verification", "summary"], audiences: ["OWNER", "SITTER"], fallback: "按规则开工单并通知主人。" }),
  notify: define({ name: "notify", title: "发送站内通知", description: "发送脱敏的补证或人工处理通知。", input: orderInput.extend({ recipient: audienceSchema, message: text, priority: z.enum(["NORMAL", "HIGH"]), idempotencyKey: id.optional() }).strict(), output: z.object({ notificationId: id }).strict(), kind: "DRAFT_WRITE", stages: ["verification", "summary"], audiences: ["OWNER", "SITTER"], fallback: "使用固定规则通知文案。" }),
  write_report_draft: define({ name: "write_report_draft", title: "写报告草稿", description: "根据事实表写 AI 报告草稿，禁止验收和改订单状态。", input: orderInput.extend({ summary: text.max(120), factRefs: z.array(id) }).strict(), output: z.object({ reportId: id, saved: z.literal(true), mode: z.enum(["model", "rule"]) }).strict(), kind: "DRAFT_WRITE", stages: ["summary"], audiences: ["OWNER", "SITTER"], fallback: "用模板生成事实摘要并标注规则生成。" }),
} as const satisfies Record<string, AgentToolDefinition>;

export type AgentToolName = keyof typeof agentToolRegistry;
export const agentToolNameSchema = z.enum(Object.keys(agentToolRegistry) as [AgentToolName, ...AgentToolName[]]);
export function getAgentTool(name: string) {
  return agentToolRegistry[name as AgentToolName];
}
export function toolsForStage(stage: AgentStage): AgentToolDefinition[] {
  return Object.values(agentToolRegistry).filter((tool) => tool.stages.includes(stage));
}
export function toolDefinitionsForStage(stage: AgentStage) {
  return toolsForStage(stage).map((tool) => {
    const copy = { ...tool } as Record<string, unknown>;
    delete copy.input;
    delete copy.output;
    return copy;
  });
}
