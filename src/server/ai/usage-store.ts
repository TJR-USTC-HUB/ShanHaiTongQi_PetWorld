import { prisma } from "@/server/db";
import { createLlmAdapter, type LlmAdapter, type LlmUsageRecord, type LlmUsageStore } from "./llm";

/** Prisma adapter for model quota checks and redacted usage telemetry. */
export const prismaLlmUsageStore: LlmUsageStore = {
  async count({ orderId, dayStart }) {
    const [daily, order] = await Promise.all([
      prisma.usageLog.count({ where: { createdAt: { gte: dayStart }, mode: "real" } }),
      orderId ? prisma.usageLog.count({ where: { orderId, mode: "real" } }) : Promise.resolve(0),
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
