import { describe, expect, it, vi } from "vitest";
import { createLlmAdapter, type LlmStreamChunk, type LlmTool } from "../src/server/ai/llm";

const syntheticSecret = "SYNTHETIC_TEST_CREDENTIAL_DO_NOT_USE";
const request = { messages: [{ role: "user" as const, content: "Return a connectivity acknowledgement." }] };
const tool: LlmTool = { type: "function", function: { name: "probe", parameters: { type: "object", properties: {}, additionalProperties: false } } };
const reply = (content: string | null = "OK", toolCalls?: unknown[]) => new Response(JSON.stringify({ choices: [{ message: { content, ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls ? "tool_calls" : "stop" }] }), { status: 200 });
const realEnv = { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: syntheticSecret };

describe("B1 OpenAI-compatible LLM adapter", () => {
  it("falls back without a key and reports fake metadata without network access", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const adapter = createLlmAdapter({ env: {}, fetch: fetcher });
    expect(adapter.mode).toBe("fake");
    expect(adapter.fallbackReason).toBe("MISSING_API_KEY");
    expect((await adapter.complete(request)).content).toContain("模拟");
    expect(fetcher).not.toHaveBeenCalled();
    expect(createLlmAdapter({ env: { ...realEnv, AI_MODE: "fake" } }).mode).toBe("fake");
  });

  it.each([
    ["deepseek", "DEEPSEEK_API_KEY", "https://api.deepseek.com/chat/completions", "deepseek-flash"],
    ["openai", "OPENAI_API_KEY", "https://api.openai.com/v1/chat/completions", "gpt-5.4-mini"],
    ["qwen", "DASHSCOPE_API_KEY", "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", "qwen3.8-max"],
    ["opendev", "OPENDEV_API_KEY", "https://api.openai-next.com/v1/chat/completions", "gpt-6-astra"],
  ])("switches %s solely through environment selection", async (provider, keyName, endpoint, model) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply());
    const adapter = createLlmAdapter({ env: { LLM_PROVIDER: provider, [keyName]: syntheticSecret }, fetch: fetcher });
    const result = await adapter.complete(request);
    expect(result).toMatchObject({ mode: "real", provider, model, content: "OK" });
    expect(fetcher.mock.calls[0][0]).toBe(endpoint);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ model, stream: false });
    expect(JSON.stringify(adapter)).not.toContain(syntheticSecret);
  });

  it("supports JSON response format and complete validated function calls", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('{"ok":true}')).mockResolvedValueOnce(reply(null, [{ id: "call-1", type: "function", function: { name: "probe", arguments: "{}" } }]));
    const adapter = createLlmAdapter({ env: realEnv, fetch: fetcher });
    expect((await adapter.complete({ ...request, json: true })).content).toBe('{"ok":true}');
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0].content).toContain("JSON");
    const completed = await adapter.complete({ ...request, tools: [tool], toolChoice: "required" });
    expect(completed.toolCalls[0]).toEqual({ id: "call-1", type: "function", function: { name: "probe", arguments: "{}" } });
  });

  it("does not expose secrets from HTTP bodies, thrown network errors, or malformed output", async () => {
    const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const fetcher of [vi.fn<typeof fetch>().mockResolvedValue(new Response(syntheticSecret, { status: 401 })), vi.fn<typeof fetch>().mockRejectedValue(new Error(`Authorization: Bearer ${syntheticSecret}`)), vi.fn<typeof fetch>().mockResolvedValue(new Response(syntheticSecret))]) {
        const adapter = createLlmAdapter({ env: realEnv, fetch: fetcher });
        const error = await adapter.complete(request).catch((value: unknown) => value);
        expect(String(error)).not.toContain(syntheticSecret);
        expect(JSON.stringify(error)).not.toContain(syntheticSecret);
      }
      expect(logger).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
      expect(warning).not.toHaveBeenCalled();
    } finally { logger.mockRestore(); info.mockRestore(); warning.mockRestore(); }
  });

  it("rejects broken JSON and incomplete tool arguments without returning success", async () => {
    const brokenJson = createLlmAdapter({ env: realEnv, fetch: vi.fn<typeof fetch>().mockResolvedValue(reply("not-json")) });
    await expect(brokenJson.complete({ ...request, json: true })).rejects.toMatchObject({ code: "LLM_INVALID_JSON" });
    const brokenTool = createLlmAdapter({ env: realEnv, fetch: vi.fn<typeof fetch>().mockResolvedValue(reply(null, [{ id: "call-1", type: "function", function: { name: "probe", arguments: "{" } }])) });
    await expect(brokenTool.complete({ ...request, tools: [tool] })).rejects.toMatchObject({ code: "LLM_INVALID_JSON" });
  });

  it("parses fragmented SSE, redacts credentials split across chunks, and emits tools only after validation", async () => {
    const events = [
      { choices: [{ delta: { content: "Reply " + syntheticSecret.slice(0, 10) } }] },
      { choices: [{ delta: { content: syntheticSecret.slice(10) } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: "probe", arguments: "{" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] }, finish_reason: "tool_calls" }] },
    ];
    const encoded = new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("") + "data: [DONE]\r\n\r\n");
    const stream = new ReadableStream<Uint8Array>({ start(controller) { for (let at = 0; at < encoded.length; at += 7) controller.enqueue(encoded.slice(at, at + 7)); controller.close(); } });
    const adapter = createLlmAdapter({ env: realEnv, fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(stream)) });
    const chunks: LlmStreamChunk[] = [];
    for await (const chunk of adapter.stream({ ...request, tools: [tool] })) chunks.push(chunk);
    expect(JSON.stringify(chunks)).not.toContain(syntheticSecret);
    expect(chunks.filter((chunk) => chunk.type === "text").map((chunk) => chunk.type === "text" ? chunk.text : "").join("")).toBe("Reply [REDACTED]");
    expect(chunks.filter((chunk) => chunk.type === "tool_call")).toEqual([{ type: "tool_call", toolCall: { id: "call-1", type: "function", function: { name: "probe", arguments: "{}" } } }]);
    expect(chunks.at(-1)?.type).toBe("done");
  });

  it("rejects interrupted streams rather than returning an executable partial tool call", async () => {
    const adapter = createLlmAdapter({ env: realEnv, fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"partial","function":{"name":"probe","arguments":"{"}}]}}]}\n\n')) });
    const seen: LlmStreamChunk[] = [];
    await expect((async () => { for await (const chunk of adapter.stream({ ...request, tools: [tool] })) seen.push(chunk); })()).rejects.toMatchObject({ code: "LLM_STREAM_INCOMPLETE" });
    expect(seen).toEqual([]);
  });

  it("declines unsupported image input before any request and routes vision through configuration", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const adapter = createLlmAdapter({ env: { LLM_PROVIDER: "qwen", DASHSCOPE_API_KEY: syntheticSecret }, fetch: fetcher });
    await expect(adapter.complete({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.invalid/image.png" } }] }] })).rejects.toMatchObject({ code: "LLM_IMAGE_UNSUPPORTED" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(createLlmAdapter({ env: { OPENDEV_API_KEY: syntheticSecret }, purpose: "vision" })).toMatchObject({ provider: "opendev", model: "qwen3-vl-plus", supportsImages: true });
  });
});
