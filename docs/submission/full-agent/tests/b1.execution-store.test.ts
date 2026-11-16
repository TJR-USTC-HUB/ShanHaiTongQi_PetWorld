import { describe, expect, it, vi } from "vitest";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";

describe("B1 in-memory execution-store contract", () => {
  it("shares one in-flight event across callers and replays its completed result", async () => {
    const store = new MemoryAgentExecutionStore();
    let release!: (result: { issueId: string }) => void;
    const createIssue = vi.fn(() => new Promise<{ issueId: string }>((resolve) => { release = resolve; }));

    // These callers may be two different coordinator instances sharing a store.
    const first = store.runEvent("event-1", "fingerprint-1", createIssue);
    const second = store.runEvent("event-1", "fingerprint-1", createIssue);
    expect(first).toBe(second);
    await Promise.resolve();
    expect(createIssue).toHaveBeenCalledTimes(1);

    release({ issueId: "issue-1" });
    await expect(Promise.all([first, second])).resolves.toEqual([{ issueId: "issue-1" }, { issueId: "issue-1" }]);
    const unexpectedReplay = vi.fn(async () => ({ issueId: "issue-duplicate" }));
    expect(store.runEvent("event-1", "fingerprint-1", unexpectedReplay)).toBe(first);
    expect(unexpectedReplay).not.toHaveBeenCalled();
    expect(store.kind).toBe("memory-fake");
  });

  it("rejects a conflicting fingerprint without running or revealing either payload", async () => {
    const store = new MemoryAgentExecutionStore();
    await store.runEvent("event-1", "original-sensitive-fingerprint", async () => "saved");
    const operation = vi.fn(async () => "unexpected");
    await expect(store.runEvent("event-1", "different-sensitive-fingerprint", operation))
      .rejects.toThrow(/^AGENT_EVENT_CONFLICT$/);
    expect(operation).not.toHaveBeenCalled();
  });

  it("retains a failed event so replay cannot repeat a partially completed effect", async () => {
    const store = new MemoryAgentExecutionStore();
    const sideEffect = vi.fn();
    const operation = vi.fn(async () => {
      sideEffect();
      throw new Error("AUDIT_WRITE_FAILED");
    });
    const first = store.runEvent("event-1", "fingerprint-1", operation);
    await expect(first).rejects.toThrow("AUDIT_WRITE_FAILED");
    const second = store.runEvent("event-1", "fingerprint-1", operation);
    expect(second).toBe(first);
    await expect(second).rejects.toThrow("AUDIT_WRITE_FAILED");
    expect(sideEffect).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent tool operations and their later replay", async () => {
    const store = new MemoryAgentExecutionStore();
    const operation = vi.fn(async () => ({ notificationId: "notice-1" }));
    const first = store.runTool("tool-1", operation);
    const second = store.runTool("tool-1", operation);
    expect(first).toBe(second);
    await expect(Promise.all([first, second])).resolves.toEqual([
      { notificationId: "notice-1" }, { notificationId: "notice-1" },
    ]);
    await store.runTool("tool-1", operation);
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("retains a failed tool operation instead of executing it again", async () => {
    const store = new MemoryAgentExecutionStore();
    const operation = vi.fn(async () => { throw new Error("TOOL_FAILED"); });
    await expect(store.runTool("tool-1", operation)).rejects.toThrow("TOOL_FAILED");
    await expect(store.runTool("tool-1", operation)).rejects.toThrow("TOOL_FAILED");
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("keeps distinct events and event/tool namespaces independent", async () => {
    const store = new MemoryAgentExecutionStore();
    const values = await Promise.all([
      store.runEvent("shared-key", "fingerprint-1", async () => "event-1"),
      store.runEvent("event-2", "fingerprint-2", async () => "event-2"),
      store.runTool("shared-key", async () => "tool-1"),
    ]);
    expect(values).toEqual(["event-1", "event-2", "tool-1"]);
  });
});
