import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { conversationService, conversationServices } from "@/server/conversation/runtime";
import type { ConversationStreamEvent } from "@/lib/contracts";

const inputSchema = z.object({ messageId: z.string().min(1).max(120), message: z.string().trim().min(1).max(10_000) }).strict();

function eventChunk(event: ConversationStreamEvent) {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        void (async () => {
          try {
            for await (const event of conversationService.stream({ conversationId: id, ...input }, user.id)) {
              if (event.type === "done") {
                // Persist only after the domain service has finished. The event
                // reaches the browser after both messages are durable.
                await conversationServices.appendMessage({ sessionId: id, actorId: user.id, role: "user", text: input.message, clientMessageId: input.messageId });
                await conversationServices.appendMessage({ sessionId: id, actorId: user.id, role: "assistant", text: event.response.text, card: event.response.cards, clientMessageId: `assistant:${input.messageId}` });
              }
              controller.enqueue(encoder.encode(eventChunk(event)));
            }
          } catch {
            controller.enqueue(encoder.encode(eventChunk({ type: "error", code: "CONVERSATION_FAILED" })));
          } finally {
            controller.close();
          }
        })();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-store, max-age=0", connection: "keep-alive", "x-accel-buffering": "no" } });
  } catch (error) {
    return handleError(error);
  }
}
