import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createPlatformOrderFromConversation } from "@/server/orders/product-system";
import { triggerWorkflowStage } from "@/server/agent/workflow-runner";

const schema = z.object({ conversationId: z.string().min(1), petId: z.string().min(1).optional() }).strict();
const chunk = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;

/**
 * 确认需求并建单，同时把进度实时推给前端：建单 → AI 规划任务（读取需求、宠物档案、起草协议……）→ 完成。
 * 只推“正在做什么”，不推模型的思考内容；结果与 POST /api/orders/from-conversation 一致。
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = schema.parse(await request.json());
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: Record<string, unknown>) => { try { controller.enqueue(encoder.encode(chunk(event))); } catch { /* client gone */ } };
        void (async () => {
          try {
            send({ type: "status", message: "正在核对需求和宠物信息" });
            const result = await createPlatformOrderFromConversation(input.conversationId, user.id, undefined, input.petId);
            send({ type: "status", message: "订单已建立，AI 开始规划" });
            const agent = await triggerWorkflowStage({ orderId: result.order.id, stage: "intake-planning", trigger: "order-created-from-conversation", actorId: user.id, onProgress: (message) => send({ type: "status", message }) });
            send({ type: "done", data: { ...result, agent } });
          } catch (error) {
            const response = handleError(error);
            const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
            send({ type: "error", code: payload?.error?.code ?? "INTERNAL_ERROR", message: payload?.error?.message ?? "服务暂时不可用" });
          } finally { controller.close(); }
        })();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-store, max-age=0", connection: "keep-alive", "x-accel-buffering": "no" } });
  } catch (error) { return handleError(error); }
}
