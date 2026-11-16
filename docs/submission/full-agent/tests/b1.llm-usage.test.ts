import { describe, expect, it, vi } from "vitest";
import { createLlmAdapter, type LlmUsageRecord, type LlmUsageStore } from "../src/server/ai/llm";

const syntheticSecret = "SYNTHETIC_USAGE_TEST_CREDENTIAL";
const request = {
  messages: [{ role: "user" as const, content: "给我一个简短的确认" }],
  maxTokens: 99999,
  usage: { feature: "usage_test", userId: "user-1", orderId: "order-1" },
};

function reply() {
  return new Response(JSON.stringify({
    choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 11, completion_tokens: 7 },
  }), { status: 200 });
}

function storeWith(counts: { orderCalls: number; dailyCalls: number }): { store: LlmUsageStore; records: LlmUsageRecord[] } {
  const records: LlmUsageRecord[] = [];
  return {
    records,
    store: {
      count: vi.fn(async () => counts),
      record: vi.fn(async (record: LlmUsageRecord) => { records.push(record); }),
    },
  };
}

describe("LLM usage limits and telemetry", () => {
  it("clamps provider output, parses usage, and records only safe metadata", async () => {
    const { store, records } = storeWith({ orderCalls: 0, dailyCalls: 0 });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply());
    const adapter = createLlmAdapter({
      env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: syntheticSecret },
      fetch: fetcher,
      usageStore: store,
      limits: { maxOutputTokens: 32 },
    });
    const result = await adapter.complete(request);
    expect(result).toMatchObject({ mode: "real", usage: { inputTokens: 11, outputTokens: 7 }, fallback: false });
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body.max_tokens).toBe(32);
    expect(JSON.stringify(body)).not.toContain(syntheticSecret);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ feature: "usage_test", userId: "user-1", orderId: "order-1", model: "deepseek-flash", inputTokens: 11, outputTokens: 7, fallback: false });
    expect(records[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it("returns a rule-path result when the daily or order limit is reached", async () => {
    for (const counts of [{ orderCalls: 2, dailyCalls: 0 }, { orderCalls: 0, dailyCalls: 5 }]) {
      const { store, records } = storeWith(counts);
      const fetcher = vi.fn<typeof fetch>();
      const adapter = createLlmAdapter({
        env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: syntheticSecret },
        fetch: fetcher,
        usageStore: store,
        limits: { maxModelCallsPerOrder: 2, dailyModelCalls: 5 },
      });
      const result = await adapter.complete(request);
      expect(result.mode).toBe("fake");
      expect(result.fallbackReason).toMatch(/^MODEL_(ORDER|DAILY)_LIMIT$/);
      expect(fetcher).not.toHaveBeenCalled();
      expect(records[0]?.fallback).toBe(true);
    }
  });

  it("records a fixed fallback reason after a provider failure without leaking the error", async () => {
    const { store, records } = storeWith({ orderCalls: 0, dailyCalls: 0 });
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error(`Bearer ${syntheticSecret}`));
    const adapter = createLlmAdapter({
      env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: syntheticSecret },
      fetch: fetcher,
      usageStore: store,
    });
    const error = await adapter.complete(request).catch((value: unknown) => value);
    expect(String(error)).not.toContain(syntheticSecret);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ fallback: true, fallbackReason: "LLM_NETWORK_ERROR" });
    expect(JSON.stringify(records)).not.toContain(syntheticSecret);
  });
});
