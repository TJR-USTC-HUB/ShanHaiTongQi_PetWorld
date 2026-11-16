import { describe, expect, it, vi } from "vitest";
import { createLlmAdapter } from "@/server/ai/llm";
import { createLlmPlanner } from "@/server/agent/llm-planner";
import { FakeCarePlanAdapter, getCarePlanAdapter } from "@/server/ai";

describe("B1 model-to-tool selection and legacy fake integration", () => {
  it("advertises only injected tools and parses a validated complete native tool call", async () => {
    const fakeKey = "synthetic-private-probe-value";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: {
      content: null, tool_calls: [{ id: fakeKey, type: "function", function: { name: "get_order_context", arguments: '{"orderId":"order-1"}' } }],
    }, finish_reason: "tool_calls" }] })));
    const planner = createLlmPlanner(createLlmAdapter({ env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: fakeKey }, fetch: fetcher }));
    const calls = await planner.plan({
      event: { eventId: "event-1", orderId: "order-1", actorId: "actor-1", traceId: "trace-1", type: "REQUEST_CREATED" },
      context: { order: { orderId: "order-1", source: "MERCHANT_OWNED", status: "DRAFT", ownerId: "owner-1", petId: "pet-1" } },
      history: [], availableTools: ["get_order_context"],
    });
    expect(calls).toEqual([{ id: "[REDACTED]", name: "get_order_context", arguments: { orderId: "order-1" } }]);
    const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(sent.tools).toHaveLength(1);
    expect(sent.tools[0].function.parameters).toMatchObject({ required: ["orderId"], additionalProperties: false });
    expect(sent.tools[0].function.parameters.properties).not.toHaveProperty("actorId");
    expect(JSON.stringify(sent.messages)).not.toContain(fakeKey);
  });
  it("keeps fake care-plan output truthful with no credentials and never sends a network request", async () => {
    vi.stubEnv("AI_MODE", "real"); vi.stubEnv("LLM_PROVIDER", "deepseek"); vi.stubEnv("DEEPSEEK_API_KEY", "");
    try {
      const adapter = getCarePlanAdapter();
      expect(adapter).toBeInstanceOf(FakeCarePlanAdapter);
      expect(await adapter.generate({ petName: "奶糖", profile: { diet: "早晚各一次" } })).toMatchObject({ mode: "fake" });
    } finally { vi.unstubAllEnvs(); }
  });
});
