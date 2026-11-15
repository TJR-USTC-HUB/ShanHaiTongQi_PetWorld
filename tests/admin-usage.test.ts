import { describe, expect, it } from "vitest";
import { computeRoi, estimateCostCny } from "@/server/admin/usage";

describe("后台 AI 用量：成本估算与投入产出", () => {
  it("按估算单价算成本：deepseek-flash 输入 1、输出 2 元/百万；未知模型用默认价", () => {
    expect(estimateCostCny("deepseek-flash", 1_000_000, 1_000_000)).toBeCloseTo(3, 6);
    expect(estimateCostCny("gpt-6-astra", 1_000_000, 0)).toBeCloseTo(8, 6);
    expect(estimateCostCny("unknown-model", 1_000_000, 1_000_000)).toBeCloseTo(10, 6);
    expect(estimateCostCny(null, 0, 0)).toBe(0);
  });
  it("投入产出：假设每单 3 元、平均每单成本 0.03 元 → 100 倍；成本为 0 时不给比值", () => {
    expect(computeRoi({ revenueCents: 300, costCny: 0.03 })).toMatchObject({ revenueCny: 3, ratio: expect.closeTo(100, 6), netCny: expect.closeTo(2.97, 6) });
    expect(computeRoi({ revenueCents: 300, costCny: 0 }).ratio).toBeNull();
  });
});
