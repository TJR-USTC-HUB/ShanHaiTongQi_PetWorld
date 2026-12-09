import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

// Boundary mocks: the queue must delegate to the domain verifier and must never
// launch a duplicate generic verification stage after the canonical pass.
const { verifyTask, applyOwnerDelegation, scheduleVerificationStage, createProductLlmAdapter } = vi.hoisted(() => ({
  verifyTask: vi.fn(), applyOwnerDelegation: vi.fn(), scheduleVerificationStage: vi.fn(),
  createProductLlmAdapter: vi.fn(() => ({ mode: "real" as const })),
}));

vi.mock("@/server/orders/fulfillment", () => ({ verifyTask, applyOwnerDelegation }));
vi.mock("@/server/agent/workflow-runner", () => ({ scheduleVerificationStage }));
vi.mock("@/server/ai/usage-store", () => ({ createProductLlmAdapter }));

import { realModelActive, scheduleTaskVerification } from "@/server/agent/verification-queue";

/** Flush pending microtasks (the queue schedules work via `void (async ...)`). */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** Drive several event-loop turns so chained awaits inside the queue settle. */
async function flushAll(turns = 8) { for (let i = 0; i < turns; i += 1) await flush(); }

beforeEach(() => {
  verifyTask.mockReset();
  applyOwnerDelegation.mockReset();
  scheduleVerificationStage.mockReset();
  createProductLlmAdapter.mockClear();
  verifyTask.mockResolvedValue({ fulfillmentState: "EVIDENCE_SUPPORTED" });
  applyOwnerDelegation.mockResolvedValue({ status: "NONE" });
});

afterEach(() => { vi.clearAllTimers(); });

describe("realModelActive", () => {
  it("reports true when the product adapter is in real mode", () => {
    createProductLlmAdapter.mockReturnValueOnce({ mode: "real" });
    expect(realModelActive()).toBe(true);
  });
  it("reports false when the adapter throws (fake/disabled model)", () => {
    createProductLlmAdapter.mockImplementationOnce(() => { throw new Error("no model"); });
    expect(realModelActive()).toBe(false);
  });
});

describe("scheduleTaskVerification", () => {
  it("calls canonical verifyTask then delegation and does NOT launch the generic stage", async () => {
    scheduleTaskVerification({ taskId: "task-1", orderId: "order-1", actorId: "sitter-1", trigger: "submit" });
    await flushAll();

    expect(verifyTask).toHaveBeenCalledTimes(1);
    expect(verifyTask).toHaveBeenCalledWith("task-1", "sitter-1");
    expect(applyOwnerDelegation).toHaveBeenCalledTimes(1);
    expect(applyOwnerDelegation).toHaveBeenCalledWith("task-1");
    // The duplicate generic agent rerecords evidence and must never run here.
    expect(scheduleVerificationStage).not.toHaveBeenCalled();
  });

  it("runs verifyTask before applyOwnerDelegation (ordering)", async () => {
    const order: string[] = [];
    verifyTask.mockImplementationOnce(async () => { order.push("verify"); return {}; });
    applyOwnerDelegation.mockImplementationOnce(async () => { order.push("delegate"); return { status: "NONE" }; });

    scheduleTaskVerification({ taskId: "task-order", orderId: "order-1", actorId: "sitter-1", trigger: "submit" });
    await flushAll();

    expect(order).toEqual(["verify", "delegate"]);
  });

  it("coalesces repeat requests into one pending rerun, never concurrent", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // First call blocks so the second arrives while "running".
    verifyTask.mockImplementationOnce(async () => { await gate; return {}; });

    scheduleTaskVerification({ taskId: "task-c", orderId: "order-1", actorId: "sitter-1", trigger: "first" });
    await flush(); // enter the running state
    // Two rapid repeat requests while the first run is in flight.
    scheduleTaskVerification({ taskId: "task-c", orderId: "order-1", actorId: "sitter-1", trigger: "second" });
    scheduleTaskVerification({ taskId: "task-c", orderId: "order-1", actorId: "sitter-1", trigger: "third" });

    // Still only one in-flight verifyTask call.
    expect(verifyTask).toHaveBeenCalledTimes(1);
    release();
    await flushAll(12);

    // First run + exactly one coalesced rerun (rerun flag is boolean, not a counter).
    expect(verifyTask).toHaveBeenCalledTimes(2);
    expect(scheduleVerificationStage).not.toHaveBeenCalled();
  });

  it("does not serialize independent tasks", async () => {
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    verifyTask.mockImplementationOnce(async (id: string) => { if (id === "task-a") await gateA; return {}; });

    scheduleTaskVerification({ taskId: "task-a", orderId: "order-1", actorId: "sitter-1", trigger: "submit" });
    scheduleTaskVerification({ taskId: "task-b", orderId: "order-1", actorId: "sitter-1", trigger: "submit" });
    await flushAll();

    // task-b was never blocked behind the gated task-a.
    expect(verifyTask.mock.calls.filter(([id]) => id === "task-b")).toHaveLength(1);
    releaseA();
    await flushAll(12);
    expect(verifyTask.mock.calls.filter(([id]) => id === "task-a")).toHaveLength(1);
  });

  it("a transient failure still allows a later retry to succeed", async () => {
    verifyTask.mockRejectedValueOnce(new Error("model timeout"));

    scheduleTaskVerification({ taskId: "task-retry", orderId: "order-1", actorId: "sitter-1", trigger: "submit" });
    await flushAll();
    expect(verifyTask).toHaveBeenCalledTimes(1);
    // Delegation still attempted even after verify failure.
    expect(applyOwnerDelegation).toHaveBeenCalledTimes(1);
    expect(scheduleVerificationStage).not.toHaveBeenCalled();

    // Queue entry released after the failed run, so a later submit can retry.
    verifyTask.mockResolvedValueOnce({ fulfillmentState: "EVIDENCE_SUPPORTED" });
    scheduleTaskVerification({ taskId: "task-retry", orderId: "order-1", actorId: "sitter-1", trigger: "resubmit" });
    await flushAll();
    expect(verifyTask).toHaveBeenCalledTimes(2);
    expect(scheduleVerificationStage).not.toHaveBeenCalled();
  });
});
