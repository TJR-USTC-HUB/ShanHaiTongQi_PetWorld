/**
 * 网络诊断：每秒推一条消息，共 8 条，不需要登录、不读任何数据。
 * 手机打开 /stream-test.html 就能看到每条消息实际到达的时间，用来区分“网络/代理慢”还是“应用慢”。
 */
export async function GET() {
  const encoder = new TextEncoder();
  const started = Date.now();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (let i = 1; i <= 8; i++) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ n: i, serverMs: Date.now() - started })}\n\n`));
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-store, max-age=0", connection: "keep-alive", "x-accel-buffering": "no" } });
}
