import config from "../../../config/llm.json";
import { z } from "zod";

export type LlmProvider = keyof typeof config.providers;
export type LlmToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type LlmTool = { type: "function"; function: { name: string; description?: string; parameters: Record<string, unknown> } };
export type LlmContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type LlmMessage = { role: "system" | "user" | "assistant" | "tool"; content: string | LlmContentPart[] | null; tool_call_id?: string; tool_calls?: LlmToolCall[] };
export type LlmRequest = {
  messages: LlmMessage[];
  tools?: LlmTool[];
  toolChoice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  json?: boolean;
  maxTokens?: number;
};
export type LlmMetadata = { mode: "fake" | "real"; provider: LlmProvider; model: string; supportsImages: boolean; fallbackReason?: string };
export type LlmCompletion = LlmMetadata & { content: string | null; toolCalls: LlmToolCall[]; finishReason: string };
export type LlmStreamChunk = { type: "text"; text: string } | { type: "tool_call"; toolCall: LlmToolCall } | { type: "done"; completion: LlmCompletion };
export interface LlmAdapter extends LlmMetadata {
  complete(request: LlmRequest): Promise<LlmCompletion>;
  stream(request: LlmRequest): AsyncGenerator<LlmStreamChunk>;
}

// Deliberately retain only fixed codes/status: upstream bodies and thrown errors
// can contain credentials, request headers, or private model input.
export class LlmError extends Error {
  constructor(public readonly code: string, public readonly status?: number) {
    super(code);
    this.name = "LlmError";
  }
}

const toolCallSchema = z.object({ id: z.string().min(1), type: z.literal("function"), function: z.object({ name: z.string().min(1), arguments: z.string() }) });
const responseSchema = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable().optional(), tool_calls: z.array(toolCallSchema).optional() }), finish_reason: z.string() })).min(1) });

function parseJson(value: string): unknown {
  try { return JSON.parse(value); } catch { throw new LlmError("LLM_INVALID_JSON"); }
}

function validateCompletion(completion: LlmCompletion, request: LlmRequest): LlmCompletion {
  if (!["stop", "tool_calls"].includes(completion.finishReason)) throw new LlmError("LLM_INCOMPLETE_OUTPUT");
  for (const call of completion.toolCalls) {
    if (!z.record(z.unknown()).safeParse(parseJson(call.function.arguments)).success) throw new LlmError("LLM_INVALID_TOOL_ARGUMENTS");
  }
  if (!completion.content && completion.toolCalls.length === 0) throw new LlmError("LLM_EMPTY_OUTPUT");
  if (request.json && completion.content) parseJson(completion.content);
  return completion;
}

function fakeAdapter(metadata: LlmMetadata): LlmAdapter {
  const complete = async (request: LlmRequest): Promise<LlmCompletion> => ({ ...metadata, mode: "fake", content: request.json ? '{"mode":"fake","message":"模拟输出，待人工确认"}' : "模拟输出，待人工确认", toolCalls: [], finishReason: "stop" });
  return {
    ...metadata, mode: "fake", complete,
    async *stream(request) {
      const completion = await complete(request);
      yield { type: "text", text: completion.content ?? "" };
      yield { type: "done", completion };
    },
  };
}

export function createLlmAdapter(options: { env?: Record<string, string | undefined>; fetch?: typeof fetch; purpose?: "text" | "vision" } = {}): LlmAdapter {
  const env = options.env ?? process.env;
  const purpose = options.purpose ?? "text";
  const route = config.purposes[purpose];
  const selected = purpose === "text" ? (env.LLM_PROVIDER?.trim() || route.provider || config.default_provider) : route.provider;
  if (!Object.hasOwn(config.providers, selected)) throw new LlmError("LLM_PROVIDER_UNKNOWN");
  const provider = selected as LlmProvider;
  const settings = config.providers[provider];
  const visionRoute = purpose === "vision" ? config.purposes.vision : undefined;
  const metadata: LlmMetadata = { mode: "real", provider, model: visionRoute?.model ?? settings.model, supportsImages: visionRoute?.supports_images ?? settings.supports_images };
  const apiKey = env[settings.key_env]?.trim();
  if (env.AI_MODE === "fake" || !apiKey) return fakeAdapter({ ...metadata, model: "fake", fallbackReason: env.AI_MODE === "fake" ? "AI_MODE_FAKE" : "MISSING_API_KEY" });
  const secrets = Object.values(config.providers).map((p) => env[p.key_env]?.trim()).filter((value): value is string => Boolean(value));
  const scrub = (text: string) => secrets.reduce((clean, secret) => clean.split(secret).join("[REDACTED]"), text);
  const fetcher = options.fetch ?? globalThis.fetch;
  const hasImages = (request: LlmRequest) => request.messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"));
  const checkImages = (request: LlmRequest) => { if (hasImages(request) && !metadata.supportsImages) throw new LlmError("LLM_IMAGE_UNSUPPORTED"); };

  async function send(request: LlmRequest, stream: boolean): Promise<Response> {
    checkImages(request);
    if (!request.messages.length) throw new LlmError("LLM_MESSAGES_REQUIRED");
    const messages = request.json ? [{ role: "system", content: "Return a valid JSON object only." }, ...request.messages] : request.messages;
    const body = { ...settings.request_defaults, model: metadata.model, messages, stream,
      [settings.token_limit_parameter]: request.maxTokens ?? 2048,
      ...(request.json ? { response_format: { type: "json_object" } } : {}),
      ...(request.tools?.length ? { tools: request.tools, tool_choice: request.toolChoice ?? "auto" } : {}),
    };
    let response: Response;
    try {
      response = await fetcher(`${settings.base_url.replace(/\/$/, "")}/chat/completions`, { method: "POST", redirect: "error", headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(config.request_timeout_ms) });
    } catch { throw new LlmError("LLM_NETWORK_ERROR"); }
    if (!response.ok) throw new LlmError("LLM_HTTP_ERROR", response.status);
    return response;
  }

  return {
    ...metadata,
    async complete(request) {
      const response = await send(request, false);
      let raw: unknown;
      try { raw = await response.json(); } catch { throw new LlmError("LLM_INVALID_JSON"); }
      const parsed = responseSchema.safeParse(raw);
      if (!parsed.success) throw new LlmError("LLM_INVALID_RESPONSE");
      const choice = parsed.data.choices[0];
      return validateCompletion({ ...metadata, content: choice.message.content ? scrub(choice.message.content) : null, toolCalls: (choice.message.tool_calls ?? []).map((call) => ({ ...call, id: scrub(call.id), function: { name: scrub(call.function.name), arguments: scrub(call.function.arguments) } })), finishReason: choice.finish_reason }, request);
    },
    async *stream(request) {
      const response = await send(request, true);
      if (!response.body) throw new LlmError("LLM_STREAM_MISSING");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = ""; let content = ""; let pendingText = ""; let finishReason = ""; let doneMarker = false; let totalBytes = 0;
      const secretTailLength = Math.max(0, ...secrets.map((secret) => secret.length - 1));
      const calls = new Map<number, LlmToolCall>();
      try {
        while (!doneMarker) {
          const chunk = await reader.read();
          pending += decoder.decode(chunk.value, { stream: !chunk.done });
          totalBytes += chunk.value?.length ?? 0;
          if (totalBytes > 1_048_576) throw new LlmError("LLM_STREAM_TOO_LARGE");
          let boundary: RegExpExecArray | null;
          while ((boundary = /\r?\n\r?\n/.exec(pending))) {
            const event = pending.slice(0, boundary.index); pending = pending.slice(boundary.index + boundary[0].length);
            const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
            if (!data) continue;
            if (data === "[DONE]") { doneMarker = true; break; }
            const parsed = streamEventSchema.safeParse(parseJson(data));
            if (!parsed.success || parsed.data.error) throw new LlmError("LLM_INVALID_STREAM");
            const choice = parsed.data.choices?.[0];
            if (!choice) continue;
            if (choice.delta?.content) {
              content += choice.delta.content;
              pendingText += choice.delta.content;
              let safeLength = Math.max(0, pendingText.length - secretTailLength);
              for (const secret of secrets) {
                let at = pendingText.indexOf(secret);
                while (at >= 0 && at < safeLength) {
                  if (at + secret.length > safeLength) safeLength = at;
                  at = pendingText.indexOf(secret, at + 1);
                }
              }
              if (safeLength) { yield { type: "text", text: scrub(pendingText.slice(0, safeLength)) }; pendingText = pendingText.slice(safeLength); }
            }
            for (const part of choice.delta?.tool_calls ?? []) {
              const call = calls.get(part.index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
              call.id += part.id ?? "";
              call.function.name += part.function?.name ?? "";
              call.function.arguments += part.function?.arguments ?? "";
              calls.set(part.index, call);
            }
            if (choice.finish_reason) finishReason = choice.finish_reason;
          }
          if (chunk.done) break;
        }
        if (!doneMarker) throw new LlmError("LLM_STREAM_INCOMPLETE");
        const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => toolCallSchema.safeParse(call));
        if (toolCalls.some((call) => !call.success)) throw new LlmError("LLM_INVALID_TOOL_ARGUMENTS");
        const completion = validateCompletion({ ...metadata, content: content ? scrub(content) : null, toolCalls: toolCalls.map((call) => { if (!call.success) throw new LlmError("LLM_INVALID_TOOL_ARGUMENTS"); return { ...call.data, id: scrub(call.data.id), function: { name: scrub(call.data.function.name), arguments: scrub(call.data.function.arguments) } }; }), finishReason }, request);
        // Retain a secret-length tail across chunks; never release a partial
        // tool call before the stream ends and its arguments have been parsed.
        if (pendingText) yield { type: "text", text: scrub(pendingText) };
        for (const toolCall of completion.toolCalls) yield { type: "tool_call", toolCall };
        yield { type: "done", completion };
      } catch (error) {
        if (error instanceof LlmError) throw error;
        throw new LlmError("LLM_STREAM_ERROR");
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    },
  };
}

const streamEventSchema = z.object({
  error: z.unknown().optional(),
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullable().optional(), tool_calls: z.array(z.object({ index: z.number().int().nonnegative(), id: z.string().optional(), function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional() })).optional() }).optional(),
    finish_reason: z.string().nullable().optional(),
  })).optional(),
});
