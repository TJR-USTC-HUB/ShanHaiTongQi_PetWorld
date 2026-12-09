import config from "../../../config/llm.json";
import { z } from "zod";
import { buildAiKeyHubSignedRequest, loadAiKeyHubDevice, postWithHostOverride } from "./aikeyhub";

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
  /** Runtime-only metadata. It is never included in the provider request body. */
  usage?: LlmUsageContext;
};
export type LlmUsageContext = {
  feature: string;
  userId?: string;
  orderId?: string;
  /** Set when a caller served this response from its own cache. */
  cacheHit?: boolean;
};
export type LlmUsageRecord = LlmUsageContext & {
  mode: "fake" | "real";
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  durationMs: number;
  fallback: boolean;
  fallbackReason?: string;
};
export type LlmUsageCounts = { orderCalls: number; dailyCalls: number };
export type LlmUsageStore = {
  count: (query: { orderId?: string; dayStart: Date }) => Promise<LlmUsageCounts>;
  record: (record: LlmUsageRecord) => Promise<void>;
};
export type LlmLimits = {
  maxOutputTokens: number;
  maxModelCallsPerOrder: number;
  dailyModelCalls: number;
};
export type LlmMetadata = { mode: "fake" | "real"; provider: LlmProvider; model: string; supportsImages: boolean; supportsToolCalls?: boolean; supportsVision?: boolean; fallbackReason?: string };
export type LlmUsage = { inputTokens?: number; outputTokens?: number };
export type LlmCompletion = LlmMetadata & {
  content: string | null;
  toolCalls: LlmToolCall[];
  finishReason: string;
  usage?: LlmUsage;
  durationMs?: number;
  cacheHit?: boolean;
  fallback?: boolean;
};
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
const responseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable().optional(), tool_calls: z.array(toolCallSchema).optional() }), finish_reason: z.string() })).min(1),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).optional(),
});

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

/**
 * Record a model call without allowing metrics failures to break the business
 * flow. The record contains only fixed metadata and token counts; it never
 * receives the request messages or provider response body.
 */
export async function recordLlmUsage(store: LlmUsageStore | undefined, record: LlmUsageRecord): Promise<void> {
  if (!store) return;
  try { await store.record(record); } catch { /* usage telemetry is best effort */ }
}

function dayStart(now: number): Date {
  const value = new Date(now);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveLimits(env: Record<string, string | undefined>): LlmLimits {
  return {
    maxOutputTokens: readPositiveInt(env.LLM_MAX_OUTPUT_TOKENS, config.limits.max_output_tokens),
    maxModelCallsPerOrder: readPositiveInt(env.LLM_MAX_MODEL_CALLS_PER_ORDER, config.limits.max_model_calls_per_order),
    dailyModelCalls: readPositiveInt(env.LLM_DAILY_MODEL_CALLS, config.limits.daily_model_calls),
  };
}

function fallbackCompletion(metadata: LlmMetadata, request: LlmRequest, reason: string, durationMs = 0): LlmCompletion {
  return {
    ...metadata,
    mode: "fake",
    model: "fake",
    fallbackReason: reason,
    content: request.json ? '{"mode":"fake","message":"已切换规则路径，待人工确认"}' : "已切换规则路径，待人工确认",
    toolCalls: [],
    finishReason: "stop",
    durationMs,
    cacheHit: false,
    fallback: true,
  };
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

export function createLlmAdapter(options: {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  purpose?: "text" | "vision";
  /** 覆盖该用途配置里的模型名（视觉主模型失败时换备用模型）。 */
  model?: string;
  /** Inject a store in the product boundary; unit tests can use an in-memory store. */
  usageStore?: LlmUsageStore;
  limits?: Partial<LlmLimits>;
  now?: () => number;
} = {}): LlmAdapter {
  const env = options.env ?? process.env;
  const purpose = options.purpose ?? "text";
  const limits = { ...resolveLimits(env), ...options.limits };
  const usageStore = options.usageStore;
  const now = options.now ?? Date.now;
  const route = config.purposes[purpose];
  // 视觉用途默认走配置里的供应商；部署可用 VISION_PROVIDER/VISION_MODEL 覆盖（如统一 AIKeyHub 网关），
  // 不改配置文件也能切换，单测仍能固定在自己的供应商上。
  const visionOverride = purpose === "vision" ? (env.VISION_PROVIDER?.trim() || undefined) : undefined;
  const selected = purpose === "text"
    ? (env.LLM_PROVIDER?.trim() || route.provider || config.default_provider)
    : (visionOverride ?? route.provider);
  if (!Object.hasOwn(config.providers, selected)) throw new LlmError("LLM_PROVIDER_UNKNOWN");
  const provider = selected as LlmProvider;
  const settings = config.providers[provider];
  // When the vision provider is overridden at runtime we must not leak the
  // old purposes.vision model/fallback (e.g. a Qwen model) into the request.
  // The overridden provider's own settings.model / settings flags apply
  // unless VISION_MODEL explicitly overrides the model name.
  const useVisionRoute = purpose === "vision" && !visionOverride;
  const visionRoute = useVisionRoute ? config.purposes.vision : undefined;
  const envModel = purpose === "text" ? (env[`${provider.toUpperCase()}_MODEL`]?.trim() || env.LLM_MODEL?.trim()) : undefined;
  const visionEnvModel = purpose === "vision" && visionOverride ? (env.VISION_MODEL?.trim() || undefined) : undefined;
  const metadata: LlmMetadata = {
    mode: "real",
    provider,
    model: options.model ?? visionEnvModel ?? visionRoute?.model ?? envModel ?? settings.model,
    supportsImages: useVisionRoute ? (visionRoute?.supports_images ?? settings.supports_images) : settings.supports_images,
    supportsToolCalls: Boolean(settings.supports_tool_calls),
    supportsVision: useVisionRoute ? Boolean(visionRoute?.supports_images ?? settings.supports_vision) : Boolean(settings.supports_vision),
  };
  const isAiKeyHub = provider === "aikeyhub";
  const aiKeyHubDevice = isAiKeyHub ? loadAiKeyHubDevice(env[settings.key_env]) : undefined;
  const apiKey = isAiKeyHub ? undefined : env[settings.key_env]?.trim();
  if (env.AI_MODE === "fake" || (isAiKeyHub ? !aiKeyHubDevice : !apiKey)) {
    return fakeAdapter({ ...metadata, model: "fake", fallbackReason: env.AI_MODE === "fake" ? "AI_MODE_FAKE" : "MISSING_API_KEY" });
  }
  const secrets = [
    ...Object.entries(config.providers)
      .filter(([name]) => name !== "aikeyhub")
      .map(([, p]) => env[p.key_env]?.trim()),
    aiKeyHubDevice?.privateKeyPem,
  ].filter((value): value is string => Boolean(value));
  const scrub = (text: string) => secrets.reduce((clean, secret) => clean.split(secret).join("[REDACTED]"), text);
  const fetcher = options.fetch ?? globalThis.fetch;
  const hasImages = (request: LlmRequest) => request.messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"));
  const checkImages = (request: LlmRequest) => { if (hasImages(request) && !metadata.supportsImages) throw new LlmError("LLM_IMAGE_UNSUPPORTED"); };

  async function checkLimit(request: LlmRequest): Promise<string | undefined> {
    if (!usageStore || !request.usage) return undefined;
    try {
      const counts = await usageStore.count({ orderId: request.usage.orderId, dayStart: dayStart(now()) });
      if (counts.dailyCalls >= limits.dailyModelCalls) return "MODEL_DAILY_LIMIT";
      if (request.usage.orderId && counts.orderCalls >= limits.maxModelCallsPerOrder) return "MODEL_ORDER_LIMIT";
    } catch {
      // A metrics database outage must not block a user request. The business
      // boundary still receives the model result and can surface telemetry.
    }
    return undefined;
  }

  async function send(request: LlmRequest, stream: boolean): Promise<{ response: Response; startedAt: number }> {
    checkImages(request);
    if (!request.messages.length) throw new LlmError("LLM_MESSAGES_REQUIRED");
    const limitReason = await checkLimit(request);
    if (limitReason) throw new LlmError(limitReason);
    const messages = request.json ? [{ role: "system", content: "Return a valid JSON object only." }, ...request.messages] : request.messages;
    const maxTokens = Math.max(1, Math.min(request.maxTokens ?? limits.maxOutputTokens, limits.maxOutputTokens));
    const body = { ...settings.request_defaults, model: metadata.model, messages, stream,
      [settings.token_limit_parameter]: maxTokens,
      // 部分网关的模型（如 OpenDev 上的 Qwen-Omni）开了 response_format 会在 JSON 后面多吐 ``` 破坏格式：provider 里写 "response_format": false 即可关掉，提示词里已要求只返回 JSON
      ...(request.json && (settings as { response_format?: boolean }).response_format !== false ? { response_format: { type: "json_object" } } : {}),
      ...(request.tools?.length ? { tools: request.tools, tool_choice: request.toolChoice ?? "auto" } : {}),
    };
    const startedAt = now();
    let response: Response;
    const bodyText = JSON.stringify(body);
    const signal = AbortSignal.timeout(config.request_timeout_ms);
    if (isAiKeyHub && aiKeyHubDevice) {
      const signed = buildAiKeyHubSignedRequest({
        device: aiKeyHubDevice,
        bodyText,
        localUrl: env.AIKEYHUB_LOCAL_URL?.trim() || env.AIKEYHUB_BASE_URL?.trim(),
        nowMs: startedAt,
      });
      try {
        response = !options.fetch && signed.headers.host
          ? await postWithHostOverride(signed.url, { headers: signed.headers, body: bodyText, signal })
          : await fetcher(signed.url, { method: "POST", redirect: "error", headers: signed.headers, body: bodyText, signal });
      } catch { throw new LlmError("LLM_NETWORK_ERROR"); }
    } else {
      const baseUrl = env[`${provider.toUpperCase()}_BASE_URL`]?.trim() || settings.base_url;
      try {
        response = await fetcher(`${baseUrl.replace(/\/$/, "")}/chat/completions`, { method: "POST", redirect: "error", headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` }, body: bodyText, signal });
      } catch { throw new LlmError("LLM_NETWORK_ERROR"); }
    }
    if (!response.ok) throw new LlmError("LLM_HTTP_ERROR", response.status);
    return { response, startedAt };
  }

  return {
    ...metadata,
    async complete(request) {
      const startedAt = now();
      try {
        const { response } = await send(request, false);
        let raw: unknown;
        try { raw = await response.json(); } catch { throw new LlmError("LLM_INVALID_JSON"); }
        const parsed = responseSchema.safeParse(raw);
        if (!parsed.success) throw new LlmError("LLM_INVALID_RESPONSE");
        const choice = parsed.data.choices[0];
        const completion = validateCompletion({ ...metadata, content: choice.message.content ? scrub(choice.message.content) : null, toolCalls: (choice.message.tool_calls ?? []).map((call) => ({ ...call, id: scrub(call.id), function: { name: scrub(call.function.name), arguments: scrub(call.function.arguments) } })), finishReason: choice.finish_reason, usage: parsed.data.usage ? { inputTokens: parsed.data.usage.prompt_tokens, outputTokens: parsed.data.usage.completion_tokens } : undefined, durationMs: Math.max(0, now() - startedAt), cacheHit: request.usage?.cacheHit ?? false, fallback: false }, request);
        if (request.usage) await recordLlmUsage(usageStore, { ...request.usage, mode: "real", model: metadata.model, inputTokens: completion.usage?.inputTokens, outputTokens: completion.usage?.outputTokens, durationMs: completion.durationMs ?? 0, fallback: false });
        return completion;
      } catch (error) {
        const reason = error instanceof LlmError ? error.code : "LLM_OUTPUT_UNAVAILABLE";
        const durationMs = Math.max(0, now() - startedAt);
        if (request.usage) await recordLlmUsage(usageStore, { ...request.usage, mode: "real", model: metadata.model, durationMs, fallback: true, fallbackReason: reason });
        if (reason === "MODEL_DAILY_LIMIT" || reason === "MODEL_ORDER_LIMIT") return fallbackCompletion(metadata, request, reason, durationMs);
        throw error instanceof LlmError ? error : new LlmError("LLM_OUTPUT_UNAVAILABLE");
      }
    },
    async *stream(request) {
      const startedAt = now();
      let response: Response;
      try { response = (await send(request, true)).response; } catch (error) {
        const reason = error instanceof LlmError ? error.code : "LLM_OUTPUT_UNAVAILABLE";
        const durationMs = Math.max(0, now() - startedAt);
        if (request.usage) await recordLlmUsage(usageStore, { ...request.usage, mode: "real", model: metadata.model, durationMs, fallback: true, fallbackReason: reason });
        if (reason === "MODEL_DAILY_LIMIT" || reason === "MODEL_ORDER_LIMIT") {
          yield { type: "text", text: fallbackCompletion(metadata, request, reason, durationMs).content ?? "" };
          yield { type: "done", completion: fallbackCompletion(metadata, request, reason, durationMs) };
          return;
        }
        throw error instanceof LlmError ? error : new LlmError("LLM_OUTPUT_UNAVAILABLE");
      }
      if (!response.body) {
        if (request.usage) await recordLlmUsage(usageStore, { ...request.usage, mode: "real", model: metadata.model, durationMs: Math.max(0, now() - startedAt), fallback: true, fallbackReason: "LLM_STREAM_MISSING" });
        throw new LlmError("LLM_STREAM_MISSING");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = ""; let content = ""; let pendingText = ""; let finishReason = ""; let doneMarker = false; let totalBytes = 0;
      const secretTailLength = Math.max(0, ...secrets.map((secret) => secret.length - 1));
      const calls = new Map<number, LlmToolCall>();
      let streamUsage: LlmUsage | undefined;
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
            if (parsed.data.usage) streamUsage = { inputTokens: parsed.data.usage.prompt_tokens, outputTokens: parsed.data.usage.completion_tokens };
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
        const completion = validateCompletion({ ...metadata, content: content ? scrub(content) : null, toolCalls: toolCalls.map((call) => { if (!call.success) throw new LlmError("LLM_INVALID_TOOL_ARGUMENTS"); return { ...call.data, id: scrub(call.data.id), function: { name: scrub(call.data.function.name), arguments: scrub(call.data.function.arguments) } }; }), finishReason, usage: streamUsage, durationMs: Math.max(0, now() - startedAt), cacheHit: request.usage?.cacheHit ?? false, fallback: false }, request);
        if (request.usage) await recordLlmUsage(usageStore, { ...request.usage, mode: "real", model: metadata.model, durationMs: completion.durationMs ?? 0, fallback: false });
        // Retain a secret-length tail across chunks; never release a partial
        // tool call before the stream ends and its arguments have been parsed.
        if (pendingText) yield { type: "text", text: scrub(pendingText) };
        for (const toolCall of completion.toolCalls) yield { type: "tool_call", toolCall };
        yield { type: "done", completion };
      } catch (error) {
        const reason = error instanceof LlmError ? error.code : "LLM_STREAM_ERROR";
        if (request.usage) await recordLlmUsage(usageStore, { ...request.usage, mode: "real", model: metadata.model, durationMs: Math.max(0, now() - startedAt), fallback: true, fallbackReason: reason });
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
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).optional(),
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullable().optional(), tool_calls: z.array(z.object({ index: z.number().int().nonnegative(), id: z.string().optional(), function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional() })).optional() }).optional(),
    finish_reason: z.string().nullable().optional(),
  })).optional(),
});
