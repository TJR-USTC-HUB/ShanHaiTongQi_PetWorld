import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";

const toolLabels: Record<string, string> = {
  ask_user: "向用户提问",
  request_location: "请求一次定位",
  request_photo: "要求补拍照片",
  select_address: "请求选择服务地点",
  confirm_requirements: "请求确认需求",
  save_requirement_slots: "保存需求草稿",
  propose_contract_draft: "生成协议草案",
  record_check_result: "记录审核点发现",
  open_issue: "开立转人工工单",
  notify: "发送站内通知",
  write_report_draft: "生成报告草稿",
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const order = await prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        ownerId: true,
        sitterId: true,
        agentRuns: { orderBy: { createdAt: "asc" }, take: 100, select: { id: true, stage: true, trigger: true, modelMode: true, status: true, degraded: true, steps: true, memoryVersion: true, traceId: true, createdAt: true } },
        agentToolCalls: { orderBy: { createdAt: "asc" }, take: 200, select: { id: true, runId: true, stage: true, toolName: true, durationMs: true, isError: true, degraded: true, traceId: true, createdAt: true, outputRedacted: true } },
      },
    });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== user.id && order.sitterId !== user.id && user.role !== "ADMIN") throw new OrderError("FORBIDDEN", "无权查看订单 AI 时间线");
    return jsonOk({ timeline: { orderId: order.id, runs: order.agentRuns, toolCalls: order.agentToolCalls.map((call) => ({ ...call, title: toolLabels[call.toolName] ?? "AI 工具动作" })) } });
  } catch (error) {
    return handleError(error);
  }
}
