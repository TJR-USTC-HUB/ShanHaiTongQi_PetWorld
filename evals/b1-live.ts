import "dotenv/config";
import { createLlmAdapter, LlmError, type LlmTool } from "../src/server/ai/llm";

let stage = "configuration";
async function main() {
  const adapter = createLlmAdapter({ env: { ...process.env, AI_MODE: "real" } });
  const metadata = { provider: adapter.provider, model: adapter.model, mode: adapter.mode };
  if (adapter.mode !== "real") {
    console.log(JSON.stringify({ ...metadata, status: "skipped", reason: adapter.fallbackReason }));
    process.exitCode = 2;
    return;
  }
  stage = "text";
  const textStart = Date.now();
  const text = await adapter.complete({ usage: { feature: "connectivity_probe" }, messages: [{ role: "user", content: "Connectivity probe only. Reply exactly OK." }], maxTokens: 32 });
  if (text.content?.trim() !== "OK") throw new LlmError("LIVE_TEXT_PROBE_UNEXPECTED");
  const textDurationMs = Date.now() - textStart;
  console.log(JSON.stringify({ ...metadata, stage, status: "passed", durationMs: textDurationMs, usage: text.usage ?? null }));
  const tool: LlmTool = { type: "function", function: { name: "b1_connectivity_probe", description: "Return the fixed probe value; this tool has no business side effects.", parameters: { type: "object", properties: { probe: { type: "string", enum: ["b1"] } }, required: ["probe"], additionalProperties: false } } };
  const toolStart = Date.now();
  stage = "tool";
  const called = await adapter.complete({ usage: { feature: "connectivity_probe_tool" }, messages: [{ role: "user", content: "Call b1_connectivity_probe with probe b1. This is a connectivity probe with no business side effects." }], tools: [tool], toolChoice: { type: "function", function: { name: tool.function.name } }, maxTokens: 128 });
  const call = called.toolCalls[0];
  if (called.toolCalls.length !== 1 || call.function.name !== tool.function.name || JSON.parse(call.function.arguments).probe !== "b1") throw new LlmError("LIVE_TOOL_PROBE_UNEXPECTED");
  console.log(JSON.stringify({ ...metadata, status: "passed", text: { status: "passed", durationMs: textDurationMs, usage: text.usage ?? null }, tool: { status: "passed", durationMs: Date.now() - toolStart, toolCallReceived: true, usage: called.usage ?? null } }));
}

main().catch((error: unknown) => {
  console.error(JSON.stringify({ status: "failed", stage, code: error instanceof LlmError ? error.code : "LIVE_PROBE_FAILED", ...(error instanceof LlmError && error.status ? { httpStatus: error.status } : {}) }));
  process.exitCode = 1;
});
