import { V5ApiError } from "@/lib/auth/guard";

/** Stream transport; the completed answer is committed before publishing its result. */
export function pocketStream(task: () => Promise<unknown>, traceId: string) {
  let cancelled = false;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const event = (name: string, value: unknown) => {
        if (!cancelled) controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`));
      };
      void (async () => {
        try {
          event("status", { status: "processing", trace_id: traceId });
          const result = await task();
          const answer = result && typeof result === "object" && "answer" in result ? result.answer : null;
          if (typeof answer === "string") event("delta", { text: answer, trace_id: traceId });
          event("result", { data: result, trace_id: traceId });
        } catch (error) {
          event("error", { message: error instanceof V5ApiError ? error.message : "这次回应暂时没有完成，请稍后重试", trace_id: traceId });
        } finally { if (!cancelled) controller.close(); }
      })();
    },
    cancel() { cancelled = true; },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "private, no-store", "x-accel-buffering": "no", "x-content-type-options": "nosniff" } });
}
