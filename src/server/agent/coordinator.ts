import { createHash } from "node:crypto";
import { z } from "zod";
import {
  agentEventSchema, agentToolCallSchema, authorizedAgentContextSchema, toolContracts,
  type AgentEvent, type AgentToolCall, type AuthorizedAgentContext, type OrderDomainServices, type ToolName, type AgentReferenceAuthorizer,
} from "@/lib/contracts";
import type { AgentExecutionStore } from "./execution-store";

export type AgentServices = Pick<OrderDomainServices, "readOrderContext" | "readTask" | "appendOrderEvent">;
export interface ToolExecutionContext {
  event: AgentEvent;
  context: AuthorizedAgentContext;
  idempotencyKey: string;
}
export type AgentToolHandler = (input: Record<string, unknown>, context: ToolExecutionContext) => Promise<unknown>;
export type AgentToolHandlers = Partial<Record<ToolName, AgentToolHandler>>;
export interface ToolOutcome { call: AgentToolCall; output: unknown; }
export interface AgentPlanInput {
  event: AgentEvent;
  context: AuthorizedAgentContext;
  history: ToolOutcome[];
  availableTools: ToolName[];
}
export interface AgentPlanner { plan(input: AgentPlanInput): Promise<AgentToolCall[]>; }
export interface AgentRunResult {
  eventId: string;
  traceId: string;
  state: "WAITING" | "HUMAN_REVIEW" | "FAILED";
  sideEffects: number;
  outcomes: ToolOutcome[];
  reason?: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
function outputInScope(value: unknown, orderId: string, petId: string): boolean {
  if (Array.isArray(value)) return value.every((item) => outputInScope(item, orderId, petId));
  if (value && typeof value === "object") return Object.entries(value).every(([key, item]) => {
    if (key === "orderId" && item !== orderId) return false;
    if (key === "petId" && item !== petId) return false;
    return outputInScope(item, orderId, petId);
  });
  return true;
}

/** Defense in depth: business services must still provide only authorized, minimal data. */
export function redactAgentText(value: string): string {
  return value
    .replace(/\bsk-[\w-]+\b/g, "[REDACTED]")
    .replace(/(?:\+?86[- ]?)?1[3-9]\d{9}/g, "[REDACTED_PHONE]")
    .replace(/(?:地址|住址|门禁|门锁|门码|门牌|电话|手机|钥匙|密码)\s*[:：=]?[^，。；;\n]*/g, "[REDACTED_PRIVATE]")
    .replace(/[\u4e00-\u9fffA-Za-z0-9]{1,30}(?:路|街|巷|弄)\s*\d+号[^，。；;\n]*/g, "[REDACTED_ADDRESS]");
}
export function redactAgentValue(value: unknown): unknown {
  if (typeof value === "string") return redactAgentText(value);
  if (Array.isArray(value)) return value.map(redactAgentValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !/^(address|addressRef|homeAddress|serviceAddress|detailedAddress|rawAddress|phone|phoneNumber|door|doorCode|password|apiKey|secret|token|captureToken|csrf|verifier|lat|lng|latitude|longitude|coordinates|coordinate|coords|position|location|rawLocation|rawCoordinates|serviceLocation|geo|objectKey|originalObjectKey|previewObjectKey)$/i.test(key))
      .map(([key, item]) => [key, redactAgentValue(item)]));
  }
  return value;
}

/**
 * Text that is safe to persist in an agent finding, issue or notification.
 * The model is never an authority for private data, so this helper is also
 * used on values that originated from a model before they reach the database.
 */
export function redactAgentTextForStorage(value: unknown, maxLength = 500): string {
  return redactAgentText(String(value ?? "")).slice(0, maxLength);
}

export function createAgentCoordinator(options: {
  services: AgentServices;
  planner: AgentPlanner;
  handlers: AgentToolHandlers;
  store: AgentExecutionStore;
  loadAuthorizedContext?: (event: AgentEvent) => Promise<AuthorizedAgentContext>;
  authorizeReference?: AgentReferenceAuthorizer;
}) {
  const { services, planner, handlers, store } = options;
  return {
    /** Call only from an authenticated backend; actorId is never taken from model arguments. */
    async handle(input: unknown): Promise<AgentRunResult> {
      const event = agentEventSchema.parse(input);
      // Reauthorize even on a replay before returning a cached result.
      const order = await services.readOrderContext(event.orderId, event.actorId).catch(() => { throw new Error("AGENT_ACCESS_DENIED"); });
      if (order.orderId !== event.orderId) throw new Error("AGENT_ORDER_SCOPE_MISMATCH");
      const projectedOrder = {
        orderId: order.orderId, source: order.source, ownerId: order.ownerId, petId: order.petId,
        providerId: order.providerId, sitterId: order.sitterId, status: order.status,
        district: order.district, serviceType: order.serviceType, contractVersion: order.contractVersion,
      };
      const extra = options.loadAuthorizedContext ? await options.loadAuthorizedContext(event) : {};
      const context = authorizedAgentContextSchema.parse(redactAgentValue({ ...extra, order: projectedOrder }));
      for (const resource of [...(context.tasks ?? []), ...(context.evidences ?? []), ...(context.issues ?? [])]) {
        if (resource.orderId !== event.orderId) throw new Error("AGENT_CONTEXT_SCOPE_MISMATCH");
      }
      if (context.pets?.some((pet) => pet.petId !== order.petId)) throw new Error("AGENT_PET_SCOPE_MISMATCH");
      const eventKey = `${event.orderId}:${event.eventId}`;
      return store.runEvent(eventKey, digest({ orderId: event.orderId, type: event.type }), async () => {
        let sideEffects = 0;
        const outcomes: ToolOutcome[] = [];
        const availableTools = Object.keys(handlers) as ToolName[];
        const invoked = new Set<string>();
        const callIds = new Map<string, string>();
        const result = (state: AgentRunResult["state"], reason?: string): AgentRunResult => ({ eventId: event.eventId, traceId: event.traceId, state, sideEffects, outcomes, ...(reason ? { reason } : {}) });
        const audit = async (call: AgentToolCall | undefined, state: string, payload: Record<string, unknown> = {}) => {
          const auditCallId = call ? `tc_${digest(call.id)}` : "coordinator";
          await services.appendOrderEvent(event.orderId, event.actorId, "AGENT_ACTION", {
            event_id: event.eventId, trace_id: event.traceId, tool_call_id: auditCallId,
            tool_name: call?.name ?? "coordinator", state, ...payload,
          }, `${eventKey}:audit:${auditCallId}:${state}`, event.traceId);
        };
        try {
          // Read-only/model loops are bounded independently of the side-effect budget.
          for (let round = 0; round < 8; round++) {
            let calls: AgentToolCall[];
            try { calls = z.array(agentToolCallSchema).max(20).parse(await planner.plan({ event, context, history: outcomes, availableTools })); }
            catch { await audit(undefined, "FAILED", { error_code: "AGENT_INVALID_PLAN" }); return result("FAILED", "AGENT_INVALID_PLAN"); }
            if (!calls.length) return result("WAITING");
            for (const call of calls) {
              const contract = toolContracts[call.name];
              const handler = handlers[call.name];
              const parsed = contract.input.safeParse(call.arguments);
              if (!handler || !parsed.success) {
                await audit(call, "FAILED", { error_code: handler ? "AGENT_INVALID_ARGUMENTS" : "AGENT_TOOL_UNAVAILABLE" });
                return result("FAILED", handler ? "AGENT_INVALID_ARGUMENTS" : "AGENT_TOOL_UNAVAILABLE");
              }
              const args = parsed.data as Record<string, unknown>;
              const callFingerprint = digest({ name: call.name, args });
              if (callIds.has(call.id) && callIds.get(call.id) !== callFingerprint) {
                await audit(undefined, "FAILED", { error_code: "AGENT_CALL_ID_CONFLICT" });
                return result("FAILED", "AGENT_CALL_ID_CONFLICT");
              }
              callIds.set(call.id, callFingerprint);
              if (args.orderId !== event.orderId) {
                await audit(call, "FAILED", { error_code: "AGENT_ORDER_SCOPE_MISMATCH" });
                return result("FAILED", "AGENT_ORDER_SCOPE_MISMATCH");
              }
              if (typeof args.taskId === "string") {
                try {
                  const task = await services.readTask(args.taskId, event.actorId);
                  if (task.orderId !== event.orderId) throw new Error("AGENT_RESOURCE_SCOPE_MISMATCH");
                } catch {
                  await audit(call, "FAILED", { error_code: "AGENT_RESOURCE_SCOPE_MISMATCH" });
                  return result("FAILED", "AGENT_RESOURCE_SCOPE_MISMATCH");
                }
              }
              if (typeof args.issueId === "string" && !context.issues?.some((issue) => issue.issueId === args.issueId && issue.orderId === event.orderId)) {
                await audit(call, "FAILED", { error_code: "AGENT_ISSUE_SCOPE_MISMATCH" });
                return result("FAILED", "AGENT_ISSUE_SCOPE_MISMATCH");
              }
              const evidenceIds = [...(Array.isArray(args.evidenceIds) ? args.evidenceIds : []), ...(Array.isArray(args.newEvidenceIds) ? args.newEvidenceIds : [])];
              if (evidenceIds.some((id) => !context.evidences?.some((evidence) => evidence.evidenceId === id && (typeof args.taskId !== "string" || evidence.taskId === args.taskId)))) {
                await audit(call, "FAILED", { error_code: "AGENT_EVIDENCE_SCOPE_MISMATCH" });
                return result("FAILED", "AGENT_EVIDENCE_SCOPE_MISMATCH");
              }
              for (const [field, kind] of [["requestId", "request"], ["reportId", "report"]] as const) {
                if (typeof args[field] !== "string") continue;
                const authorized = await (options.authorizeReference?.({ kind, id: args[field], orderId: event.orderId, actorId: event.actorId }) ?? Promise.resolve(false)).catch(() => false);
                if (!authorized) {
                  await audit(call, "FAILED", { error_code: "AGENT_REFERENCE_NOT_AUTHORIZED" });
                  return result("FAILED", "AGENT_REFERENCE_NOT_AUTHORIZED");
                }
              }
              if (call.name === "create_tasks" && (order.status !== "CONFIRMED" || args.contractVersion !== order.contractVersion)) {
                await audit(call, "FAILED", { error_code: "AGENT_CONTRACT_NOT_CONFIRMED" });
                return result("FAILED", "AGENT_CONTRACT_NOT_CONFIRMED");
              }
              const idempotencyKey = `${eventKey}:${call.name}:${digest(args)}`;
              if (contract.sideEffect && !invoked.has(idempotencyKey) && sideEffects >= 5) {
                await audit(call, "HUMAN_REVIEW", { reason: "AGENT_SIDE_EFFECT_LIMIT", idempotency_key: idempotencyKey });
                return result("HUMAN_REVIEW", "AGENT_SIDE_EFFECT_LIMIT");
              }
              const output = await store.runTool(idempotencyKey, async () => {
                if (contract.sideEffect) sideEffects++;
                invoked.add(idempotencyKey);
                await audit(call, "REQUESTED", { input_digest: digest(args), idempotency_key: idempotencyKey });
                try {
                  const raw = await handler(args, { event, context, idempotencyKey });
                  const validated = contract.output.parse(raw);
                  if (!outputInScope(validated, event.orderId, order.petId)) throw new Error("AGENT_OUTPUT_SCOPE_MISMATCH");
                  // Persist only identifiers/digests, never arguments, provider errors or personal data.
                  const outputRef = validated && typeof validated === "object" && !Array.isArray(validated)
                    ? Object.entries(validated).find(([key]) => /^(verificationId|issueId|notificationId|reportId|contractId|visitId|requestId|eventId)$/.test(key))?.[1] : undefined;
                  await audit(call, "SUCCEEDED", { output_digest: digest(validated), ...(typeof outputRef === "string" ? { output_ref: outputRef } : {}), idempotency_key: idempotencyKey });
                  if (call.name === "open_issue") {
                    const issue = toolContracts.open_issue.output.parse(redactAgentValue(validated));
                    context.issues = [...(context.issues ?? []), issue];
                  }
                  return redactAgentValue(validated);
                } catch {
                  await audit(call, "FAILED", { error_code: "AGENT_TOOL_FAILED", idempotency_key: idempotencyKey });
                  throw new Error("AGENT_TOOL_FAILED");
                }
              });
              outcomes.push({ call, output });
            }
          }
          await audit(undefined, "HUMAN_REVIEW", { reason: "AGENT_ROUND_LIMIT" });
          return result("HUMAN_REVIEW", "AGENT_ROUND_LIMIT");
        } catch {
          // Do not expose raw domain/model errors, which may contain private context or credentials.
          return result("FAILED", "AGENT_EXECUTION_FAILED");
        }
      });
    },
  };
}
