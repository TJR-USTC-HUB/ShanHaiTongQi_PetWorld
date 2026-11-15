import { prisma } from "@/server/db";
import { createLlmAdapter, type LlmAdapter, type LlmUsageRecord, type LlmUsageStore } from "./llm";

/** Prisma adapter for model quota checks and redacted usage telemetry. */
export const prismaLlmUsageStore: LlmUsageStore = {
  async count({ orderId, dayStart }) {
    const [daily, order] = await Promise.all([
      // 只数真正成功的模型调用：回退记录（含因超额产生的 MODEL_*_LIMIT 记录）不能再占额度，否则超额后会自我放大、永久降级。
      prisma.usageLog.count({ where: { createdAt: { gte: dayStart }, mode: "real", fallback: false } }),
      orderId ? prisma.usageLog.count({ where: { orderId, mode: "real", fallback: false } }) : Promise.resolve(0),
    ]);
    return { dailyCalls: daily, orderCalls: order };
  },
  async record(record: LlmUsageRecord) {
    await prisma.usageLog.create({
      data: {
        userId: record.userId,
        orderId: record.orderId,
        feature: record.feature,
        mode: record.mode,
        model: record.model,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        durationMs: record.durationMs,
        cacheHit: Boolean(record.cacheHit),
        fallback: record.fallback,
        fallbackReason: record.fallbackReason,
      },
    });
  },
};

export function createProductLlmAdapter(options: Parameters<typeof createLlmAdapter>[0] = {}): LlmAdapter {
  return createLlmAdapter({ ...options, usageStore: options.usageStore ?? prismaLlmUsageStore });
}
