import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { agentToolRegistry, toolsForStage } from "@/server/agent/tools";
import { createAgentInteraction, expireAgentInteractions, readOrderAgentMemory, recordAgentToolCall, respondAgentInteraction, updateOrderAgentMemory } from "@/server/agent/workflow-memory";
import { buildStageInput, createStagePlanner, createWorkflowToolHandlers, runStage, type StageAction, type StageInput, type StageOutcome } from "@/server/agent/workflow-runner";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";

let ownerId = "";
let sitterId = "";
let orderId = "";
let petId = "";

beforeAll(async () => {
  const owner = await prisma.user.create({ data: { phone: `188${Date.now().toString().slice(-8)}`, displayName: "工作流测试主人" } });
  const sitter = await prisma.user.create({ data: { phone: `189${Date.now().toString().slice(-8)}`, displayName: "工作流测试宠托师" } });
  ownerId = owner.id;
  sitterId = sitter.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug: `workflow-${Date.now()}`, name: "工作流猫", species: "猫", profile: { personality: "怕生", diet: "每次40克", internalAddress: "北京市海淀区测试路1号", phone: "13800000000" }, publicPrefs: {} } });
  petId = pet.id;
  const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, sitterId, petId: pet.id, requestRaw: "猫咪照护", requestParsed: { known: { serviceType: "CAT_HOME_VISIT" } } } });
  orderId = order.id;
  await prisma.careContractV13.create({ data: { orderId, version: 1, content: { secret: "门禁密码 2468", serviceLocation: "北京市海淀区测试路1号", tasks: [{ code: "CARE", title: "照护", instruction: "按协议照护", checks: [{ id: "CARE-CHECK", capability: "TEXT_NOTE", explanation: "记录照护结果" }] }] }, requiredEvidence: [], verificationQuestions: [], contractHash: `workflow-${Date.now()}`, approvalStatus: "ACTIVE" } });
});

afterAll(async () => {
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
  if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe("AI workflow tool registry", () => {
  it("exposes MCP-shaped definitions with stage and safety metadata", () => {
    const definition = agentToolRegistry.ask_user;
    expect(definition).toMatchObject({ name: "ask_user", kind: "INTERACTION", stages: ["intake-planning", "verification"] });
    expect(definition.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(definition.outputSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(agentToolRegistry).not.toHaveProperty("confirm_order");
    expect(agentToolRegistry).not.toHaveProperty("accept_report");
    expect(toolsForStage("summary").map((tool) => tool.name)).toContain("write_report_draft");
    expect(toolsForStage("summary").map((tool) => tool.name)).not.toContain("request_photo");
  });
});

describe("durable order work memory and interactions", () => {
  it("increments memory versions and redacts private values", async () => {
    const initial = await readOrderAgentMemory(orderId);
    const intake = await updateOrderAgentMemory({ orderId, stage: "intake-planning", section: "intake", data: { known: { district: "海淀区", address: "北京市海淀区某路1号", phone: "13800000000" } } });
    const intakeAgain = await updateOrderAgentMemory({ orderId, stage: "intake-planning", section: "intake", data: { asked: ["预算"] } });
    const plan = await updateOrderAgentMemory({ orderId, stage: "intake-planning", section: "plan", data: { contractVersion: 1, note: "标准方案" } });
    expect(intake.version).toBeGreaterThan(initial.version);
    expect(intakeAgain.version).toBeGreaterThan(intake.version);
    expect(plan.version).toBeGreaterThan(intakeAgain.version);
    expect(JSON.stringify(intake.intake)).not.toContain("某路1号");
    expect(JSON.stringify(intake.intake)).not.toContain("13800000000");
    expect(intakeAgain.intake.data).toMatchObject({ known: { district: "海淀区" }, asked: ["预算"] });
    expect(plan.plan.data).toMatchObject({ contractVersion: 1 });
  });

  it("deduplicates pending interaction, supports decline idempotency and does not re-request declined permission", async () => {
    const first = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "select_address", audience: "OWNER", input: { orderId } });
    const samePending = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "select_address", audience: "OWNER", input: { orderId, changed: true } });
    expect(samePending.id).toBe(first.id);
    const declined = await respondAgentInteraction({ id: first.id, actorId: ownerId, action: "decline", idempotencyKey: "decline-address-1" });
    const repeated = await respondAgentInteraction({ id: first.id, actorId: ownerId, action: "decline", idempotencyKey: "decline-address-2" });
    expect(declined.status).toBe("DECLINED");
    expect(repeated.status).toBe("DECLINED");
    const noSecondRequest = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "select_address", audience: "OWNER", input: { orderId } });
    expect(noSecondRequest.id).toBe(first.id);
    expect(noSecondRequest.status).toBe("DECLINED");
  });

  it("keeps accepted interactions idempotent and never stores private fields", async () => {
    const interaction = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "confirm_requirements", audience: "OWNER", input: { orderId, address: "北京市海淀区测试路1号", phone: "13800000000", doorCode: "2468" } });
    const accepted = await respondAgentInteraction({ id: interaction.id, actorId: ownerId, action: "accept", result: { address: "北京市海淀区测试路1号", phone: "13800000000", doorCode: "2468" } });
    const repeated = await respondAgentInteraction({ id: interaction.id, actorId: ownerId, action: "decline", result: { phone: "13800000000" } });
    expect(accepted.status).toBe("ACCEPTED");
    expect(repeated.status).toBe("ACCEPTED");
    const row = await prisma.agentInteraction.findUniqueOrThrow({ where: { id: interaction.id } });
    const stored = JSON.stringify(row.input) + JSON.stringify(row.result);
    expect(stored).not.toContain("测试路1号");
    expect(stored).not.toContain("13800000000");
    expect(stored).not.toContain("2468");
  });

  it("redacts sensitive tool-call input and output before durable audit storage", async () => {
    const traceId = `trace-${Date.now()}`;
    await recordAgentToolCall({ orderId, stage: "intake-planning", toolName: "get_pet_profile", input: { orderId, address: "北京市海淀区测试路1号", phone: "13800000000", latitude: 39.99, doorCode: "2468" }, output: { address: "北京市海淀区测试路1号", phone: "13800000000", latitude: 39.99, note: "海淀区" }, traceId });
    const row = await prisma.agentToolCall.findFirstOrThrow({ where: { orderId, traceId }, orderBy: { createdAt: "desc" } });
    const stored = JSON.stringify(row.inputRedacted) + JSON.stringify(row.outputRedacted);
    expect(stored).not.toContain("测试路1号");
    expect(stored).not.toContain("13800000000");
    expect(stored).not.toContain("2468");
    expect(stored).not.toContain("39.99");
    expect(stored).toContain("海淀区");
  });

  it("uses a new interaction scope for a different location purpose", async () => {
    const depart = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "request_location", audience: "OWNER", input: { orderId, purpose: "DEPART" } });
    await respondAgentInteraction({ id: depart.id, actorId: ownerId, action: "decline" });
    const arrive = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "request_location", audience: "OWNER", input: { orderId, purpose: "ARRIVE" } });
    expect(arrive.id).not.toBe(depart.id);
  });

  it("supports cancel and expiry while rejecting another actor", async () => {
    const cancelled = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "ask_user", audience: "OWNER", input: { orderId, audience: "OWNER", questions: [{ id: "cancel-q", type: "text", question: "补充信息？", reason: "测试" }] } });
    await expect(respondAgentInteraction({ id: cancelled.id, actorId: sitterId, action: "cancel" })).rejects.toThrow("AGENT_INTERACTION_FORBIDDEN");
    const cancelledResult = await respondAgentInteraction({ id: cancelled.id, actorId: ownerId, action: "cancel" });
    expect(cancelledResult.status).toBe("CANCELLED");

    const expired = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "ask_user", audience: "OWNER", input: { orderId, audience: "OWNER", questions: [{ id: "expire-q", type: "text", question: "补充信息？", reason: "测试" }] }, expiresAt: new Date(Date.now() - 1_000) });
    await expireAgentInteractions(prisma);
    const expiredResult = await respondAgentInteraction({ id: expired.id, actorId: ownerId, action: "accept" });
    expect(expiredResult.status).toBe("EXPIRED");
  });

  it("builds model context from the authorized pet field whitelist", async () => {
    const input = await buildStageInput(orderId, "intake-planning", "privacy-projection");
    const serialized = JSON.stringify(input.order);
    expect(serialized).toContain("怕生");
    expect(serialized).not.toContain("地址");
    expect(serialized).not.toContain("phone");
    expect(serialized).not.toContain("internalAddress");
    expect(serialized).not.toContain("门禁密码");
    expect(serialized).not.toContain("测试路1号");
  });

  it("returns only an opaque order-scoped saved address choice", async () => {
    await prisma.order.update({ where: { id: orderId }, data: { addressRef: "address-ref-workflow", district: "海淀区" } });
    const handlers = createWorkflowToolHandlers(prisma);
    const result = await handlers.list_saved_addresses({ orderId }, { orderId, actorId: ownerId, stage: "intake-planning", audience: "OWNER", traceId: "trace-address", db: prisma, modelMode: "rule" });
    expect(result).toEqual({ addresses: [{ addressId: "address-ref-workflow", label: "本次服务地点", district: "海淀区" }] });
    expect(JSON.stringify(result)).not.toContain("测试路1号");
  });

  it("keeps the durable workflow prompt free of private order details", async () => {
    const input = await buildStageInput(orderId, "intake-planning", "privacy-prompt");
    let captured: LlmRequest | undefined;
    const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic-workflow-model", supportsImages: false, supportsToolCalls: true };
    const adapter: LlmAdapter = {
      ...metadata,
      async complete(request) {
        captured = request;
        return { ...metadata, content: null, toolCalls: [{ id: "safe-call", type: "function" as const, function: { name: "get_requirement_slots", arguments: JSON.stringify({ orderId }) } }], finishReason: "tool_calls" };
      },
      async *stream() { throw new Error("UNUSED_STREAM"); },
    };
    await createStagePlanner(adapter).plan(input);
    const payload = JSON.stringify(captured);
    expect(payload).toContain("海淀区");
    expect(payload).toContain("LOCATION_CHECK");
    expect(payload).toContain("cannotConclude");
    expect(payload).toContain("burden");
    for (const privateValue of ["测试路1号", "13800000000", "2468", "门禁密码"]) expect(payload).not.toContain(privateValue);
  });
});

function fakeAdapter(): LlmAdapter {
  const metadata = { mode: "fake" as const, provider: "deepseek" as const, model: "fake", supportsImages: false, supportsToolCalls: true };
  return { ...metadata, fallbackReason: "AI_MODE_FAKE", async complete() { return { ...metadata, fallbackReason: "AI_MODE_FAKE", content: "模拟输出", toolCalls: [], finishReason: "stop" }; }, async *stream() { yield { type: "text" as const, text: "模拟输出" }; } };
}

describe("three-stage workflow and provider fallbacks", () => {
  it("runs intake, verification and summary through the same durable runner in fake mode", async () => {
    const adapter = fakeAdapter();
    const stages = ["intake-planning", "verification", "summary"] as const;
    const results = [];
    for (const stage of stages) results.push(await runStage(orderId, stage, `test-${stage}`, { actorId: stage === "verification" ? sitterId : ownerId, adapter }));
    expect(results.map((result) => result.stage)).toEqual(stages);
    expect(results.every((result) => result.status === "DEGRADED" && result.degraded)).toBe(true);
    const runs = await prisma.agentRun.findMany({ where: { orderId, trigger: { startsWith: "test-" } }, orderBy: { createdAt: "asc" } });
    expect(runs.map((run) => run.stage)).toEqual(stages);
    expect(runs.every((run) => run.modelMode === "rule" && run.degraded)).toBe(true);
    expect((await readOrderAgentMemory(orderId)).version).toBeGreaterThan(1);
  });

  it("persists a monotonic work-memory checkpoint for every stage run", async () => {
    const adapter = fakeAdapter();
    const before = await readOrderAgentMemory(orderId);
    const intake = await runStage(orderId, "intake-planning", "checkpoint-intake", { actorId: ownerId, adapter });
    const afterIntake = await readOrderAgentMemory(orderId);
    const verification = await runStage(orderId, "verification", "checkpoint-verification", { actorId: sitterId, adapter });
    const afterVerification = await readOrderAgentMemory(orderId);
    const summary = await runStage(orderId, "summary", "checkpoint-summary", { actorId: ownerId, adapter });
    const afterSummary = await readOrderAgentMemory(orderId);
    const runs = await prisma.agentRun.findMany({ where: { id: { in: [intake.runId, verification.runId, summary.runId] } }, orderBy: { createdAt: "asc" } });

    expect(runs.map((run) => run.stage)).toEqual(["intake-planning", "verification", "summary"]);
    expect(runs.map((run) => run.memoryVersion)).toEqual([before.version, afterIntake.version, afterVerification.version]);
    expect(afterIntake.version).toBeGreaterThan(before.version);
    expect(afterVerification.version).toBeGreaterThan(afterIntake.version);
    expect(afterSummary.version).toBeGreaterThan(afterVerification.version);
    expect(runs.every((run) => run.skillVersionHash.length === 64)).toBe(true);
  });

  it("reloads the durable memory before the next planner turn", async () => {
    let turn = 0;
    let observedVersion = 0;
    let observedMarker: unknown;
    const planner = {
      async plan(input: StageInput): Promise<StageAction[]> {
        turn++;
        if (turn === 1) return [{ id: "save-memory", name: "save_requirement_slots", arguments: { orderId, slots: { marker: "written-in-turn-one" }, missing: [], questions: [] } }];
        observedVersion = input.memory.version;
        const intakeData = input.memory.intake.data as { slots?: { marker?: unknown } };
        observedMarker = intakeData.slots?.marker;
        return [];
      },
    };
    const before = await readOrderAgentMemory(orderId);
    await runStage(orderId, "intake-planning", "memory-refresh", { actorId: ownerId, adapter: fakeAdapter(), planner, maxSteps: 2 });
    expect(observedVersion).toBeGreaterThan(before.version);
    expect(observedMarker).toBe("written-in-turn-one");
  });

  it("suspends on an interaction and resumes with the persisted answer", async () => {
    let firstRun = true;
    const planner = {
      async plan(input: StageInput): Promise<StageAction[]> {
        if (firstRun) {
          firstRun = false;
          return [{ id: "ask-location", name: "ask_user", arguments: { orderId, audience: "OWNER", questions: [{ id: "district", type: "text", question: "服务区域？", reason: "确认服务范围" }] } }];
        }
        expect(input.history.at(-1)?.action.name).toBe("ask_user");
        expect(input.history.at(-1)?.output).toMatchObject({ action: "decline" });
        return [];
      },
    };
    const pending = await runStage(orderId, "intake-planning", "interaction-script", { actorId: ownerId, adapter: fakeAdapter(), planner, maxSteps: 1 });
    expect(pending.status).toBe("WAITING");
    expect(pending.outcomes[0]?.output).toMatchObject({ inputRequired: { resultType: "input_required", requestState: expect.any(String) } });
    const interaction = await prisma.agentInteraction.findFirstOrThrow({ where: { orderId, actorId: ownerId, toolName: "ask_user", status: "PENDING" }, orderBy: { createdAt: "desc" } });
    await respondAgentInteraction({ id: interaction.id, actorId: ownerId, action: "decline", idempotencyKey: `resume-${Date.now()}` });
    const resumed = await runStage(orderId, "intake-planning", "interaction-response", { actorId: ownerId, adapter: fakeAdapter(), planner, maxSteps: 1 });
    expect(resumed.status).toBe("DEGRADED");
    expect(resumed.outcomes.some((outcome) => outcome.action.name === "get_requirement_slots")).toBe(true);
  });

  it("uses JSON action fallback when a real provider has no tool-call support", async () => {
    const input = await buildStageInput(orderId, "intake-planning", "json-fallback-test");
    const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic", supportsImages: false, supportsToolCalls: false };
    const adapter: LlmAdapter = {
      ...metadata,
      async complete() { return { ...metadata, content: JSON.stringify({ id: "json-action", name: "save_requirement_slots", arguments: { orderId, slots: {}, missing: [], questions: [] } }), toolCalls: [], finishReason: "stop" }; },
      async *stream() { throw new Error("UNUSED_STREAM"); },
    };
    const actions = await createStagePlanner(adapter).plan(input);
    expect(actions).toEqual([{ id: "json-action", name: "save_requirement_slots", arguments: { orderId, slots: {}, missing: [], questions: [] } }]);
  });

  it("falls back to the rule path after repeated real-model planner failures", async () => {
    const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic", supportsImages: false, supportsToolCalls: true };
    const requests: LlmRequest[] = [];
    const adapter: LlmAdapter = { ...metadata, async complete(request) { requests.push(request); throw new Error("synthetic provider failure"); }, async *stream() { throw new Error("UNUSED_STREAM"); } };
    const result = await runStage(orderId, "intake-planning", "provider-failure-test", { actorId: ownerId, adapter });
    expect(result.status).toBe("DEGRADED");
    expect(result.degraded).toBe(true);
    expect(result.outcomes.at(-1)?.action.name).toBe("save_requirement_slots");
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.messages)).toContain("AGENT_MODEL_OUTPUT_INVALID");
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: result.runId } });
    expect(run.modelMode).toBe("rule");
    expect(JSON.stringify(await prisma.agentToolCall.findMany({ where: { runId: result.runId } }))).not.toContain("synthetic provider failure");
  });
});

describe("stage runner safety and degradation", () => {
  it("真实模型做完就收尾：重复读同样的数据，或做完后不再调用工具，都不再空转到 maxSteps", async () => {
    const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic", supportsImages: false, supportsToolCalls: true };
    const adapter: LlmAdapter = { ...metadata, async complete() { throw new Error("UNUSED"); }, async *stream() { throw new Error("UNUSED_STREAM"); } };
    let repeatTurns = 0;
    const repeating = { async plan(_input: StageInput): Promise<StageAction[]> { void _input; repeatTurns++; return [{ id: `read-${repeatTurns}`, name: "get_requirement_slots", arguments: { orderId } }]; } };
    const repeated = await runStage(orderId, "intake-planning", "finish-repeat", { actorId: ownerId, adapter, planner: repeating, maxSteps: 8 });
    expect(repeated.status).toBe("COMPLETED"); expect(repeated.degraded).toBe(false); expect(repeated.steps).toBe(2); expect(repeatTurns).toBe(2);
    let doneTurns = 0;
    const finishing = { async plan(_input: StageInput): Promise<StageAction[]> { void _input; doneTurns++; return doneTurns === 1 ? [{ id: "read", name: "get_requirement_slots", arguments: { orderId } }] : []; } };
    const done = await runStage(orderId, "intake-planning", "finish-empty", { actorId: ownerId, adapter, planner: finishing, maxSteps: 8 });
    expect(done.status).toBe("COMPLETED"); expect(done.steps).toBe(2);
  });

  it("returns errors to the loop and degrades after two invalid calls", async () => {
    let calls = 0;
    const planner = { async plan(_input: StageInput): Promise<StageAction[]> { void _input; calls++; return [{ id: `bad-${calls}`, name: "write_report_draft", arguments: { orderId } }]; } };
    const result = await runStage(orderId, "intake-planning", "test-invalid-tool", { actorId: ownerId, planner });
    expect(result.status).toBe("DEGRADED");
    expect(result.degraded).toBe(true);
    expect(result.outcomes.some((outcome) => outcome.isError)).toBe(true);
    expect((await prisma.agentRun.findUnique({ where: { id: result.runId } }))?.degraded).toBe(true);
    expect(await prisma.agentToolCall.count({ where: { runId: result.runId, isError: true } })).toBeGreaterThanOrEqual(1);
  });

  it("rejects a tool outside the stage allowlist and an audience spoof", async () => {
    let calls = 0;
    const planner = { async plan(input: StageInput): Promise<StageAction[]> {
      void input;
      calls++;
      return calls === 1
        ? [{ id: "forbidden-skill", name: "get_fact_table", arguments: { orderId } }]
        : [{ id: "forbidden-audience", name: "ask_user", arguments: { orderId, audience: "SITTER", questions: [{ id: "q", type: "text", question: "请补充", reason: "测试" }] } }];
    } };
    const result = await runStage(orderId, "intake-planning", "test-skill-and-audience", { actorId: ownerId, planner, maxSteps: 2 });
    expect(result.status).toBe("DEGRADED");
    expect(result.outcomes.some((outcome) => outcome.error === "AGENT_TOOL_STAGE_FORBIDDEN")).toBe(true);
    expect(result.outcomes.some((outcome) => outcome.error === "AGENT_TOOL_AUDIENCE_FORBIDDEN")).toBe(true);
    const errors = await prisma.agentToolCall.findMany({ where: { runId: result.runId, isError: true } });
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects a tool call that targets another order", async () => {
    const otherOrder = await prisma.order.create({ data: { ownerId, petId: petId, status: "SUBMITTED", source: "PLATFORM_MATCHED", priceCents: 1000 } });
    const planner = { async plan(_input: StageInput): Promise<StageAction[]> { void _input; return [{ id: "wrong-order", name: "get_requirement_slots", arguments: { orderId: otherOrder.id } }]; } };
    const result = await runStage(orderId, "intake-planning", "test-order-scope", { actorId: ownerId, planner, maxSteps: 1 });
    expect(result.outcomes.some((outcome) => outcome.error === "AGENT_ORDER_SCOPE_MISMATCH")).toBe(true);
    await prisma.order.delete({ where: { id: otherOrder.id } });
  });

  it("passes the answered interaction back into a resumed stage", async () => {
    const interaction = await createAgentInteraction({ orderId, actorId: ownerId, stage: "intake-planning", toolName: "request_location", audience: "OWNER", input: { orderId, audience: "OWNER", purpose: "LEAVE" } });
    await respondAgentInteraction({ id: interaction.id, actorId: ownerId, action: "accept", result: { granted: true, district: "海淀区" } });
    let observedHistory: StageOutcome[] = [];
    const planner = { async plan(input: StageInput): Promise<StageAction[]> {
      observedHistory = input.history;
      return [];
    } };
    await runStage(orderId, "intake-planning", "interaction-response", { actorId: ownerId, planner, maxSteps: 1 });
    expect(observedHistory).toHaveLength(1);
    expect(observedHistory[0]?.action.name).toBe("request_location");
    expect(observedHistory[0]?.output).toMatchObject({ action: "accept", granted: true });
  });
});
