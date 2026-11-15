import pricing from "../../../config/llm-pricing.json";
import llmConfig from "../../../config/llm.json";
import { prisma } from "@/server/db";

type Price = { input: number; output: number };
const priceOf = (model: string | null | undefined): Price => (model && (pricing.models as Record<string, Price>)[model]) || pricing.default;

/** 估算一次调用的成本（元）：tokens / 百万 × 单价。单价见 config/llm-pricing.json（估算值）。 */
export function estimateCostCny(model: string | null | undefined, inputTokens: number, outputTokens: number): number {
  const price = priceOf(model);
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** 投入产出：产出 = 平台费（模拟，分）；投入 = 同一批订单的 AI 估算成本（元）。 */
export function computeRoi(input: { revenueCents: number; costCny: number }) {
  const revenueCny = input.revenueCents / 100;
  return { revenueCny, costCny: input.costCny, ratio: input.costCny > 0 ? revenueCny / input.costCny : null, netCny: revenueCny - input.costCny };
}

const beijingDayStart = (offsetDays = 0) => {
  const shifted = new Date(Date.now() + 8 * 3600_000); shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - 8 * 3600_000 + offsetDays * 86_400_000);
};

type Agg = { calls: number; fallbacks: number; inputTokens: number; outputTokens: number; costCny: number };
const emptyAgg = (): Agg => ({ calls: 0, fallbacks: 0, inputTokens: 0, outputTokens: 0, costCny: 0 });

/** 后台“AI 用量与成本”：token、调用、估算成本，按功能/模型/天/订单，以及投入产出估算。 */
export async function getAiUsageReport() {
  const weekStart = beijingDayStart(-6);
  const [byModel, byFeature, byOrder, weekRows, fees, orderCount, completedOrders] = await Promise.all([
    prisma.usageLog.groupBy({ by: ["model", "fallback"], where: { mode: "real" }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true } }),
    prisma.usageLog.groupBy({ by: ["feature", "model", "fallback"], where: { mode: "real" }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true } }),
    prisma.usageLog.groupBy({ by: ["orderId", "model"], where: { mode: "real", fallback: false, orderId: { not: null } }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true } }),
    prisma.usageLog.findMany({ where: { createdAt: { gte: weekStart }, mode: "real" }, select: { createdAt: true, model: true, fallback: true, inputTokens: true, outputTokens: true } }),
    prisma.billingEntryV13.groupBy({ by: ["orderId", "state"], _sum: { platformFeeCents: true, grossAmountCents: true } }),
    prisma.order.count(),
    prisma.order.count({ where: { status: { in: ["COMPLETED", "ARCHIVED"] } } }),
  ]);
  const add = (agg: Agg, row: { fallback: boolean; calls: number; input: number; output: number; model: string | null }) => {
    if (row.fallback) { agg.fallbacks += row.calls; return; }
    agg.calls += row.calls; agg.inputTokens += row.input; agg.outputTokens += row.output; agg.costCny += estimateCostCny(row.model, row.input, row.output);
  };
  const rowOf = (item: { fallback?: boolean; model: string | null; _count: { _all: number }; _sum: { inputTokens: number | null; outputTokens: number | null } }) => ({ fallback: Boolean(item.fallback), calls: item._count._all, input: item._sum.inputTokens ?? 0, output: item._sum.outputTokens ?? 0, model: item.model });

  const total = emptyAgg(); const models = new Map<string, Agg>();
  for (const item of byModel) { const row = rowOf(item); add(total, row); add(models.get(row.model ?? "未记录") ?? models.set(row.model ?? "未记录", emptyAgg()).get(row.model ?? "未记录")!, row); }
  const features = new Map<string, Agg>();
  for (const item of byFeature) { const row = rowOf(item); const agg = features.get(item.feature) ?? features.set(item.feature, emptyAgg()).get(item.feature)!; add(agg, row); }

  const days = Array.from({ length: 7 }, (_, index) => ({ start: beijingDayStart(index - 6), agg: emptyAgg() }));
  for (const row of weekRows) {
    const day = days.find((item) => row.createdAt >= item.start && row.createdAt < new Date(item.start.getTime() + 86_400_000));
    if (day) add(day.agg, { fallback: row.fallback, calls: 1, input: row.inputTokens ?? 0, output: row.outputTokens ?? 0, model: row.model });
  }
  const today = days[days.length - 1].agg;

  // 订单维度：每个订单的 AI 成本；有平台费记录的订单用来算投入产出
  const orderCost = new Map<string, { cost: number; tokens: number }>();
  // 只统计仍存在的订单（测试清理后遗留的调用记录对应的订单已删除，不算订单）
  const existingOrderIds = new Set((await prisma.order.findMany({ select: { id: true } })).map((item) => item.id));
  for (const item of byOrder) {
    if (!item.orderId || !existingOrderIds.has(item.orderId)) continue;
    const row = rowOf(item); const entry = orderCost.get(item.orderId) ?? { cost: 0, tokens: 0 };
    entry.cost += estimateCostCny(row.model, row.input, row.output); entry.tokens += row.input + row.output; orderCost.set(item.orderId, entry);
  }
  const revenueByOrder = new Map<string, { fee: number; gross: number }>();
  for (const item of fees) { const entry = revenueByOrder.get(item.orderId) ?? { fee: 0, gross: 0 }; entry.fee += item._sum.platformFeeCents ?? 0; entry.gross = Math.max(entry.gross, item._sum.grossAmountCents ?? 0); revenueByOrder.set(item.orderId, entry); }
  const billedOrders = [...revenueByOrder.keys()];
  const revenueCents = billedOrders.reduce((sum, id) => sum + (revenueByOrder.get(id)?.fee ?? 0), 0);
  const billedCost = billedOrders.reduce((sum, id) => sum + (orderCost.get(id)?.cost ?? 0), 0);
  const orders = [...orderCost.values()];
  const avgCostPerOrder = orders.length ? orders.reduce((sum, item) => sum + item.cost, 0) / orders.length : 0;
  const avgTokensPerOrder = orders.length ? orders.reduce((sum, item) => sum + item.tokens, 0) / orders.length : 0;
  const avgGrossCents = billedOrders.length ? billedOrders.reduce((sum, id) => sum + (revenueByOrder.get(id)?.gross ?? 0), 0) / billedOrders.length : 0;
  // 假设每单收入 X 元（默认 3 元，见 config/llm-pricing.json）：看平均每单 AI 成本能不能被覆盖
  const completedIds = new Set((await prisma.order.findMany({ where: { status: { in: ["COMPLETED", "ARCHIVED"] } }, select: { id: true } })).map((item) => item.id));
  const assumedRevenue = pricing.assumedRevenuePerOrderCny;
  const assumed = (ids: string[]) => {
    const entries = ids.map((id) => orderCost.get(id)).filter((item): item is { cost: number; tokens: number } => Boolean(item));
    const cost = entries.reduce((sum, item) => sum + item.cost, 0); const count = entries.length;
    const avgCost = count ? cost / count : 0;
    return { orders: count, revenueCny: count * assumedRevenue, costCny: cost, avgCostCny: avgCost, ratio: avgCost > 0 ? assumedRevenue / avgCost : null, netPerOrderCny: assumedRevenue - avgCost };
  };
  const dailyLimit = Number(process.env.LLM_DAILY_MODEL_CALLS) || llmConfig.limits.daily_model_calls;

  const list = (map: Map<string, Agg>) => [...map.entries()].map(([name, agg]) => ({ name, ...agg })).sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
  return {
    generatedAt: new Date().toISOString(),
    totals: { ...total, tokens: total.inputTokens + total.outputTokens },
    today: { ...today, tokens: today.inputTokens + today.outputTokens, dailyLimit },
    last7Days: days.map((day) => ({ day: new Date(day.start.getTime() + 8 * 3600_000).toISOString().slice(5, 10), ...day.agg, tokens: day.agg.inputTokens + day.agg.outputTokens })),
    byModel: list(models), byFeature: list(features).slice(0, 12),
    perOrder: { ordersWithUsage: orders.length, avgCostCny: avgCostPerOrder, avgTokens: avgTokensPerOrder, totalOrders: orderCount, completedOrders },
    roi: { ...computeRoi({ revenueCents, costCny: billedCost }), billedOrders: billedOrders.length, avgGrossCents, commissionRate: pricing.commissionRate,
      // 平均每单 AI 成本要被平台费覆盖：订单金额至少 = 成本 / 抽成比例
      breakEvenOrderCny: pricing.commissionRate > 0 ? avgCostPerOrder / pricing.commissionRate : null },
    assumed: { revenuePerOrderCny: assumedRevenue, allOrders: assumed([...orderCost.keys()]), completedOrders: assumed([...orderCost.keys()].filter((id) => completedIds.has(id))) },
    pricing: { note: pricing.note, models: pricing.models, default: pricing.default },
  };
}
