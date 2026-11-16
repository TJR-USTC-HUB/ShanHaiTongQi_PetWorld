import { describe, expect, it, vi } from "vitest";
import { draftCareContractToolResultSchema, type AgentEvent } from "@/lib/contracts";
import { createDraftCareContractTool } from "@/server/agent/care-contract";
import { MemoryCareContractDomainServices } from "@/server/agent/care-contract-memory";
import { createAgentCoordinator } from "@/server/agent/coordinator";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";
import { buildCareContractTemplate, hashCareContract } from "@/server/ai/care-contract";
import { createLlmAdapter } from "@/server/ai/llm";
import { careInput } from "./fixtures/b3";

function fixture() {
  const input = careInput();
  const services = new MemoryCareContractDomainServices([input]);
  const handler = createDraftCareContractTool(services, createLlmAdapter({ env: {} }));
  const event: AgentEvent = { eventId: "event-care-1", orderId: input.order.orderId, actorId: input.order.ownerId, traceId: "trace-care-1", type: "REQUEST_COMPLETED" };
  const context = { order: input.order };
  return { input, services, handler, event, execution: { event, context, idempotencyKey: "draft-key-1" } };
}

describe("B3 domain-only contract tool using an explicit memory fake", () => {
  it("writes one draft through A's port without changing order status or approving anything", async () => {
    const f = fixture(); const result = draftCareContractToolResultSchema.parse(await f.handler({ orderId: f.event.orderId }, f.execution));
    expect(result).toMatchObject({ version: 1, mode: "fake", modelAttempts: 0 });
    expect(result.draft.approval).toEqual({ state: "PENDING_OWNER", approvedBy: null, approvedAt: null });
    expect((await f.services.readDrafts(f.event.orderId, f.event.actorId))).toHaveLength(1);
    expect((await f.services.readOrderContext(f.event.orderId, f.event.actorId)).status).toBe("DRAFT");
  });
  it("retains previous versions and hashes when the same order generates a new draft", async () => {
    const f = fixture(); const args = { orderId: f.event.orderId };
    const first = draftCareContractToolResultSchema.parse(await f.handler(args, f.execution));
    const second = draftCareContractToolResultSchema.parse(await f.handler(args, { ...f.execution, idempotencyKey: "draft-key-2" }));
    expect(second.version).toBe(2); expect(second.contractId).not.toBe(first.contractId);
    const drafts = await f.services.readDrafts(f.event.orderId, f.event.actorId);
    expect(drafts.map((item) => item.draft.version)).toEqual([1, 2]);
    expect(drafts[0].draft.contentHash).toBe(first.draft.contentHash);
    expect(drafts[0].draft.contentHash).toBe(hashCareContract(drafts[0].draft));
    const tampered = structuredClone(drafts[0].draft); tampered.tasks[0].instruction = "changed";
    await expect(f.services.writeContractDraft(f.event.orderId, f.event.actorId, tampered, "tamper")).rejects.toThrow("CARE_CONTRACT_VERSION_OR_SCOPE_CONFLICT");
  });
  it("deduplicates replay through the coordinator and records request/success with trace and object ID", async () => {
    const f = fixture(); const logs: Array<{ traceId: string; payload: Record<string, unknown> }> = [];
    const coordinator = createAgentCoordinator({
      services: {
        readOrderContext: f.services.readOrderContext.bind(f.services),
        readTask: async () => { throw new Error("not used"); },
        appendOrderEvent: async (_orderId, _actorId, _kind, payload, _key, traceId) => { logs.push({ payload, traceId }); return { eventId: `audit-${logs.length}` }; },
      },
      handlers: { draft_care_contract: f.handler },
      store: new MemoryAgentExecutionStore(),
      planner: { plan: async ({ history }) => history.length ? [] : [{ id: "contract-call", name: "draft_care_contract", arguments: { orderId: f.event.orderId } }] },
    });
    const [first, replay] = await Promise.all([coordinator.handle(f.event), coordinator.handle(f.event)]);
    expect(first).toEqual(replay); expect(first.state).toBe("WAITING"); expect(first.sideEffects).toBe(1);
    expect((await f.services.readDrafts(f.event.orderId, f.event.actorId))).toHaveLength(1);
    expect(logs.map((item) => item.payload.state)).toEqual(["REQUESTED", "SUCCEEDED"]);
    expect(logs.every((item) => item.traceId === f.event.traceId && item.payload.idempotency_key)).toBe(true);
    expect(logs[1].payload.output_ref).toBeDefined();
  });
  it("rejects foreign actors, orders, pet snapshots and client-supplied confirmation", async () => {
    const f = fixture(); const args = { orderId: f.event.orderId };
    await expect(f.handler(args, { ...f.execution, event: { ...f.event, actorId: "stranger" } })).rejects.toThrow("CARE_CONTRACT_INPUT_NOT_AUTHORIZED");
    await expect(f.handler({ orderId: "foreign" }, f.execution)).rejects.toThrow("CARE_CONTRACT_SCOPE_MISMATCH");
    await expect(f.handler({ ...args, actorId: "forged", approved: true }, f.execution)).rejects.toThrow();
    f.services.readCareContractInput = vi.fn(async () => ({ ...f.input, pet: { ...f.input.pet, petId: "other-pet" } }));
    await expect(f.handler(args, f.execution)).rejects.toThrow("CARE_CONTRACT_INPUT_NOT_AUTHORIZED");
    expect(await f.services.readDrafts(f.event.orderId, f.event.actorId)).toHaveLength(0);
  });
  it("fails closed when persistence fails and never returns its raw private error", async () => {
    const f = fixture(); f.services.writeContractDraft = vi.fn(async () => { throw new Error("synthetic-private-database-detail"); });
    await expect(f.handler({ orderId: f.event.orderId }, f.execution)).rejects.toThrow("CARE_CONTRACT_SAVE_FAILED");
    expect(await f.services.readDrafts(f.event.orderId, f.event.actorId)).toHaveLength(0);
  });
  it("atomically rejects a stale concurrent version and reuses only an identical idempotency key", async () => {
    const f = fixture(); const draft = buildCareContractTemplate(f.input);
    const results = await Promise.allSettled([f.services.writeContractDraft(f.event.orderId, f.event.actorId, draft, "one"), f.services.writeContractDraft(f.event.orderId, f.event.actorId, draft, "two")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await f.services.readDrafts(f.event.orderId, f.event.actorId)).toHaveLength(1);
    await expect(f.services.writeContractDraft(f.event.orderId, f.event.actorId, draft, "one")).resolves.toMatchObject({ version: 1 });
    const changed = structuredClone(draft); changed.tasks[0].instruction += "changed";
    await expect(f.services.writeContractDraft(f.event.orderId, f.event.actorId, changed, "one")).rejects.toThrow("CARE_CONTRACT_IDEMPOTENCY_CONFLICT");
  });
  it("rejects a fabricated expected answer even if the attacker recomputes the content hash", async () => {
    const f = fixture(); const draft = buildCareContractTemplate(f.input);
    const question = draft.tasks.flatMap((task) => task.verificationQuestions ?? [])[0];
    question.expectedAnswer = "黑色"; question.expectedSource.text = "黑色"; question.options = ["黑色", "未能确认"];
    draft.contentHash = hashCareContract(draft);
    await expect(f.services.writeContractDraft(f.event.orderId, f.event.actorId, draft, "forged-answer")).rejects.toThrow("CARE_QUESTION_SOURCE_MISMATCH");
    expect(await f.services.readDrafts(f.event.orderId, f.event.actorId)).toHaveLength(0);
  });
});
