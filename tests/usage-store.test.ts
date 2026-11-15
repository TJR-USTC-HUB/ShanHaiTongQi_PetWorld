import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { prismaLlmUsageStore } from "@/server/ai/usage-store";

const suffix = `usage-${Date.now()}-${Math.random().toString(16).slice(2)}`;
afterAll(async () => { await prisma.usageLog.deleteMany({ where: { feature: { startsWith: suffix } } }); });

describe("模型额度计数", () => {
  it("只统计成功的真实调用；回退记录（包括超额产生的）不占额度", async () => {
    const feature = `${suffix}-f`;
    const orderId = `order-${suffix}`;
    const base = await prismaLlmUsageStore.count({ orderId, dayStart: new Date(Date.now() - 60_000) });
    for (const fallback of [false, false, true, true, true]) {
      await prismaLlmUsageStore.record({ feature, orderId, mode: "real", model: "m", durationMs: 1, fallback, ...(fallback ? { fallbackReason: "MODEL_DAILY_LIMIT" } : {}) });
    }
    const after = await prismaLlmUsageStore.count({ orderId, dayStart: new Date(Date.now() - 60_000) });
    expect(after.orderCalls - base.orderCalls).toBe(2);
    expect(after.dailyCalls - base.dailyCalls).toBe(2);
  });
});
