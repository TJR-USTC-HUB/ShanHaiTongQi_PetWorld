import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentToolCall, OrderContext, TaskContext } from "@/lib/contracts";
import { createAgentCoordinator, type AgentPlanner, type AgentServices, type AgentToolHandlers } from "@/server/agent/coordinator";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";

const event: AgentEvent = { eventId: "event-1", orderId: "order-1", traceId: "trace-1", actorId: "owner-1", type: "EVIDENCE_SUBMITTED" };
const order: OrderContext = { orderId: "order-1", ownerId: "owner-1", petId: "pet-1", source: "MERCHANT_OWNED", status: "IN_PROGRESS" };
const task: TaskContext = { taskId: "task-1", orderId: "order-1", visitId: "visit-1", code: "WATER", status: "SUBMITTED", contractVersion: 1, requiredEvidence: ["BEFORE", "AFTER"] };
function call(index = 1, overrides: Record<string, unknown> = {}): AgentToolCall {
  return { id: `call-${index}`, name: "open_issue", arguments: { orderId: order.orderId, taskId: task.taskId, type: "MISSING_EVIDENCE", reason: `缺少后图 ${index}`, ...overrides } };
}
function fixture(calls: AgentToolCall[]) {
  const logs: Array<{ payload: Record<string, unknown>; key: string; traceId: string }> = [];
  const issues = new Map<string, unknown>();
  const services: AgentServices = {
    readOrderContext: vi.fn(async (_id, actorId) => { if (actorId !== "owner-1") throw new Error("private permission details"); return order; }),
    readTask: vi.fn(async () => task),
    appendOrderEvent: vi.fn(async (_order, _actor, _type, payload, key, traceId) => { logs.push({ payload, key, traceId }); return { eventId: `audit-${logs.length}` }; }),
  };
  const open = vi.fn(async (input: Record<string, unknown>, { idempotencyKey }: { idempotencyKey: string }) => {
    const issue = { issueId: `issue-${issues.size + 1}`, orderId: input.orderId, taskId: input.taskId, type: input.type, status: "OPEN", reason: input.reason };
    issues.set(idempotencyKey, issue); return issue;
  });
  const handlers: AgentToolHandlers = { open_issue: open };
  const plan = vi.fn<AgentPlanner["plan"]>().mockResolvedValueOnce(calls).mockResolvedValue([]);
  const store = new MemoryAgentExecutionStore();
  const coordinator = createAgentCoordinator({ services, handlers, planner: { plan }, store });
  return { logs, issues, services, handlers, plan, store, coordinator, open };
}

describe("B1 agent orchestration using explicit in-memory domain fakes", () => {
  it("deduplicates concurrent event delivery across coordinator instances, with trace/action audit", async () => {
    const f = fixture([call()]);
    const second = createAgentCoordinator({ services: f.services, handlers: f.handlers, planner: { plan: f.plan }, store: f.store });
    const [first, replay] = await Promise.all([f.coordinator.handle(event), second.handle(event)]);
    expect(replay).toEqual(first); expect(first.state).toBe("WAITING");
    expect(f.open).toHaveBeenCalledTimes(1); expect(f.issues.size).toBe(1);
    expect(f.logs.map((entry) => entry.payload.state)).toEqual(["REQUESTED", "SUCCEEDED"]);
    expect(f.logs.every((entry) => entry.traceId === event.traceId && String(entry.payload.tool_call_id).startsWith("tc_") && entry.payload.idempotency_key)).toBe(true);
    expect(JSON.stringify(f.logs)).not.toContain("缺少后图");
  });
  it("executes at most five side-effect calls and logs why the sixth requires a person", async () => {
    const f = fixture(Array.from({ length: 6 }, (_, index) => call(index + 1)));
    const result = await f.coordinator.handle(event);
    expect(result).toMatchObject({ state: "HUMAN_REVIEW", sideEffects: 5, reason: "AGENT_SIDE_EFFECT_LIMIT" });
    expect(f.open).toHaveBeenCalledTimes(5);
    expect(f.logs.at(-1)?.payload.reason).toBe("AGENT_SIDE_EFFECT_LIMIT");
  });
  it("rejects malformed arguments before side effects, without logging the raw input", async () => {
    const f = fixture([call(1, { actorId: "forged-actor" })]);
    expect(await f.coordinator.handle(event)).toMatchObject({ state: "FAILED", reason: "AGENT_INVALID_ARGUMENTS" });
    expect(f.open).not.toHaveBeenCalled(); expect(f.logs[0].payload.state).toBe("FAILED");
    expect(JSON.stringify(f.logs)).not.toContain("forged-actor");
  });
  it("rejects cross-order inputs and task references", async () => {
    const f = fixture([call(1, { orderId: "other-order" })]);
    expect(await f.coordinator.handle(event)).toMatchObject({ reason: "AGENT_ORDER_SCOPE_MISMATCH" });
    expect(f.open).not.toHaveBeenCalled();
    const g = fixture([call()]); g.services.readTask = vi.fn(async () => ({ ...task, orderId: "other-order" }));
    expect(await g.coordinator.handle(event)).toMatchObject({ state: "FAILED", reason: "AGENT_RESOURCE_SCOPE_MISMATCH" });
    expect(g.open).not.toHaveBeenCalled(); expect(g.logs[0].payload.state).toBe("FAILED");
  });
  it("reauthorizes a replay before exposing its cached result", async () => {
    const f = fixture([call()]); await f.coordinator.handle(event);
    await expect(f.coordinator.handle({ ...event, actorId: "stranger" })).rejects.toThrow("AGENT_ACCESS_DENIED");
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it("does not mark failed tools successful or expose raw provider/domain errors", async () => {
    const f = fixture([call()]); f.handlers.open_issue = async () => { throw new Error("synthetic-secret-not-for-logs"); };
    const coordinator = createAgentCoordinator({ services: f.services, handlers: f.handlers, planner: { plan: f.plan }, store: f.store });
    expect(await coordinator.handle(event)).toMatchObject({ state: "FAILED" });
    expect(f.logs.map((entry) => entry.payload.state)).toEqual(["REQUESTED", "FAILED"]);
    expect(JSON.stringify(f.logs)).not.toContain("synthetic-secret-not-for-logs");
  });
  it("stops before tool execution when the audit write fails", async () => {
    const f = fixture([call()]); f.services.appendOrderEvent = vi.fn(async () => { throw new Error("audit unavailable"); });
    expect(await f.coordinator.handle(event)).toMatchObject({ state: "FAILED" }); expect(f.open).not.toHaveBeenCalled();
  });
  it("projects and redacts authorized context before sending it to the planner", async () => {
    const f = fixture([]);
    f.services.readOrderContext = vi.fn(async () => ({ ...order, address: "private address", phone: "13912345678" }));
    const coordinator = createAgentCoordinator({ services: f.services, handlers: f.handlers, planner: { plan: f.plan }, store: f.store,
      loadAuthorizedContext: async () => ({ order, pets: [{ petId: order.petId, name: "奶糖", species: "猫", careNotes: "怕生；门禁:1234；电话13912345678" }] }),
    });
    expect((await coordinator.handle(event)).state).toBe("WAITING");
    const sent = JSON.stringify(f.plan.mock.calls[0][0].context);
    for (const privateText of ["private address", "13912345678", "1234", '"address"', '"phone"']) expect(sent).not.toContain(privateText);
    expect(sent).toContain("怕生");
  });
  it("rejects reused tool call IDs with different arguments", async () => {
    const f = fixture([call(), { ...call(2), id: "call-1" }]);
    expect(await f.coordinator.handle(event)).toMatchObject({ state: "FAILED", reason: "AGENT_CALL_ID_CONFLICT" });
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it("does not permit task creation before the backend confirms the contract", async () => {
    const f = fixture([{ id: "task-call", name: "create_tasks", arguments: { orderId: order.orderId, contractVersion: 1 } }]);
    const create = vi.fn(); f.handlers.create_tasks = create;
    expect(await f.coordinator.handle(event)).toMatchObject({ reason: "AGENT_CONTRACT_NOT_CONFIRMED" }); expect(create).not.toHaveBeenCalled();
  });
  it("rejects nested cross-order tool results before success audit or model history", async () => {
    const f = fixture([{ id: "context-call", name: "get_order_context", arguments: { orderId: order.orderId } }]);
    f.handlers.get_order_context = async () => ({ order: { ...order, orderId: "other-order" } });
    const result = await f.coordinator.handle(event);
    expect(result.state).toBe("FAILED"); expect(result.outcomes).toEqual([]);
    expect(f.logs.map((entry) => entry.payload.state)).toEqual(["REQUESTED", "FAILED"]);
  });
  it("rejects evidence references outside the authorized order/task context", async () => {
    const f = fixture([call(1, { evidenceIds: ["other-evidence"] })]);
    expect(await f.coordinator.handle(event)).toMatchObject({ reason: "AGENT_EVIDENCE_SCOPE_MISMATCH" }); expect(f.open).not.toHaveBeenCalled();
  });
  it("fails closed for request/report references until A supplies the authorization port", async () => {
    const f = fixture([{ id: "parse-call", name: "parse_request", arguments: { orderId: order.orderId, requestId: "request-1", rawText: "明天喂猫" } }]);
    const parse = vi.fn(); f.handlers.parse_request = parse;
    expect(await f.coordinator.handle(event)).toMatchObject({ reason: "AGENT_REFERENCE_NOT_AUTHORIZED" }); expect(parse).not.toHaveBeenCalled();
  });
  it("audits an authorization-service outage as failure without executing the tool", async () => {
    const f = fixture([{ id: "parse-call", name: "parse_request", arguments: { orderId: order.orderId, requestId: "request-1", rawText: "明天喂猫" } }]);
    const parse = vi.fn(); f.handlers.parse_request = parse;
    const coordinator = createAgentCoordinator({ services: f.services, handlers: f.handlers, planner: { plan: f.plan }, store: f.store,
      authorizeReference: async () => { throw new Error("synthetic private service detail"); },
    });
    expect(await coordinator.handle(event)).toMatchObject({ reason: "AGENT_REFERENCE_NOT_AUTHORIZED" });
    expect(parse).not.toHaveBeenCalled(); expect(f.logs[0].payload.state).toBe("FAILED");
    expect(JSON.stringify(f.logs)).not.toContain("synthetic private service detail");
  });
});
