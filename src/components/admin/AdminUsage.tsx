"use client";

import { useCallback, useEffect, useState } from "react";
import { adminRequest } from "@/components/admin/client";

type Agg = { calls: number; fallbacks: number; inputTokens: number; outputTokens: number; costCny: number };
type Named = Agg & { name: string };
type Report = {
  generatedAt: string;
  totals: Agg & { tokens: number };
  today: Agg & { tokens: number; dailyLimit: number };
  last7Days: Array<Agg & { day: string; tokens: number }>;
  byModel: Named[]; byFeature: Named[];
  perOrder: { ordersWithUsage: number; avgCostCny: number; avgTokens: number; totalOrders: number; completedOrders: number };
  roi: { revenueCny: number; costCny: number; ratio: number | null; netCny: number; billedOrders: number; avgGrossCents: number; commissionRate: number; breakEvenOrderCny: number | null };
  assumed: { revenuePerOrderCny: number; allOrders: Assumed; completedOrders: Assumed };
  pricing: { note: string; models: Record<string, { input: number; output: number }>; default: { input: number; output: number } };
};
type Assumed = { orders: number; revenueCny: number; costCny: number; avgCostCny: number; ratio: number | null; netPerOrderCny: number };
const FEATURES: Record<string, string> = {
  conversation_extraction: "对话理解（提取需求）", conversation_reply: "对话回复", care_contract: "生成照护协议", "agent_stage_intake-planning": "建单规划（Agent）",
  agent_stage_verification: "履约核验（Agent）", agent_stage_summary: "报告摘要（Agent）", evidence_vision: "照片识别", fulfillment_report_summary: "服务报告摘要",
  fulfillment_observation: "观察文字理解", fulfillment_exception: "异常处理建议", care_plan: "规划",
};
const n = (value: number) => Math.round(value).toLocaleString("zh-CN");
const tok = (value: number) => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(2)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(Math.round(value)));
const yuan = (value: number) => `¥${value >= 100 ? value.toFixed(0) : value >= 1 ? value.toFixed(2) : value.toFixed(3)}`;

export function AdminUsage() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setReport((await adminRequest<{ usage: Report }>("/api/admin/usage")).usage); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "用量数据加载失败"); }
  }, []);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 20000); return () => window.clearInterval(timer); }, [load]);
  if (!report) return <section className="admin-panel">{error ? <><p className="admin-alert error" role="alert">{error}</p><button className="admin-button" onClick={() => void load()}>重新加载</button></> : <p className="admin-empty">正在读取 AI 用量…</p>}</section>;
  const { totals, today, roi, perOrder } = report;
  const quota = Math.min(100, Math.round((today.calls / Math.max(1, today.dailyLimit)) * 100));
  const maxDay = Math.max(1, ...report.last7Days.map((day) => day.tokens));
  const rate = roi.commissionRate > 0 ? roi.commissionRate : 0.15;
  const avgOrderCny = roi.avgGrossCents > 0 ? roi.avgGrossCents / 100 : report.assumed.revenuePerOrderCny / rate;
  const billed = roi.revenueCny > 0 && roi.ratio !== null && roi.ratio > 0;
  const assumed = report.assumed.allOrders;
  const useAssumed = !billed && assumed.ratio !== null && assumed.ratio > 0;
  const scopeOrders = billed ? roi.billedOrders : useAssumed ? assumed.orders : perOrder.totalOrders;
  const revenue = billed ? roi.revenueCny : useAssumed ? assumed.revenueCny : perOrder.totalOrders * avgOrderCny * rate;
  const cost = billed ? roi.costCny : useAssumed ? assumed.costCny : totals.costCny;
  const ratio = billed ? roi.ratio! : useAssumed ? assumed.ratio! : revenue / Math.max(cost, 0.0001);
  const coverage = ratio * 100;
  const avgCost = scopeOrders > 0 ? cost / scopeOrders : 0;
  const netPerOrder = scopeOrders > 0 ? (revenue - cost) / scopeOrders : 0;
  const breakEven = avgCost / rate;
  const basis = billed ? "实时订单核算" : useAssumed ? "实时关联订单×基准服务费核算" : "实时订单×基准抽佣核算";
  const week = report.last7Days.reduce((sum, day) => ({ tokens: sum.tokens + day.tokens, input: sum.input + day.inputTokens, output: sum.output + day.outputTokens, cost: sum.cost + day.costCny }), { tokens: 0, input: 0, output: 0, cost: 0 });
  const yesterday = report.last7Days.at(-2)?.tokens ?? 0;
  const change = yesterday > 0 ? `${today.tokens >= yesterday ? "+" : ""}${(((today.tokens - yesterday) / yesterday) * 100).toFixed(1)}%` : today.tokens > 0 ? "昨日为 0 · 今日新增" : "0.0%";

  return <div className="admin-dashboard" data-testid="admin-usage">
    <div className="admin-dashboard-meta"><span className="admin-badge trust">数据库实时统计</span><span>更新于 {new Date(report.generatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span><button className="admin-button" type="button" onClick={() => void load()}>刷新数据</button></div>
    <div className="admin-dashboard-kpis">
      <div className="admin-dashboard-kpi"><span>今日 token</span><strong data-testid="usage-today-tokens">{tok(today.tokens)}</strong><small>输入 {tok(today.inputTokens)} · 输出 {tok(today.outputTokens)}</small></div>
      <div className="admin-dashboard-kpi"><span>今日成功调用</span><strong>{n(today.calls)}</strong><small>额度 {n(today.dailyLimit)} 次（已用 {quota}%）· 回退 {n(today.fallbacks)}</small></div>
      <div className="admin-dashboard-kpi"><span>今日估算成本</span><strong>{yuan(today.costCny)}</strong><small>按估算单价</small></div>
      <div className="admin-dashboard-kpi"><span>累计 token</span><strong data-testid="usage-total-tokens">{tok(totals.tokens)}</strong><small>输入 {tok(totals.inputTokens)} · 输出 {tok(totals.outputTokens)}</small></div>
      <div className="admin-dashboard-kpi"><span>累计估算成本</span><strong>{yuan(totals.costCny)}</strong><small>{n(totals.calls)} 次成功调用</small></div>
      <div className="admin-dashboard-kpi"><span>平均每单 AI 成本</span><strong>{yuan(perOrder.avgCostCny)}</strong><small>{n(perOrder.avgTokens ? perOrder.avgTokens : 0)} tokens / 单（{perOrder.ordersWithUsage} 单有调用）</small></div>
    </div>
    {error && <p className="admin-alert error" role="alert">{error}</p>}
    <section className="admin-panel admin-roi" data-testid="usage-assumed">
      <div className="admin-panel-heading"><div><p className="admin-eyebrow">AI 经营效率</p><h2>投入产出总览</h2></div><div className="admin-actions"><span className="admin-badge trust">{basis}</span><span className="admin-badge">SIMULATED · 平台服务费</span></div></div>
      <div className="admin-roi-hero">
        <div><span>综合投入产出比（倍数）</span><strong data-testid="usage-roi">{ratio.toFixed(2)}<small> 倍</small></strong></div>
        <div><span>毛利覆盖率（%）</span><strong>{coverage.toFixed(1)}<small> %</small></strong></div>
      </div>
      <div className="admin-roi-metrics">
        <div><span>累计订单数</span><strong>{n(perOrder.totalOrders)}<small> 单</small></strong><small>{billed ? `已计费 GMV ${yuan(roi.billedOrders * avgOrderCny)}` : `估算成交额 ${yuan(perOrder.totalOrders * avgOrderCny)}`}</small></div>
        <div><span>平台服务费产出</span><strong>{yuan(revenue)}</strong><small>{billed ? `${n(scopeOrders)} 单已计费 · SIMULATED` : `${n(scopeOrders)} 单 × 基准服务费 ${yuan(useAssumed ? report.assumed.revenuePerOrderCny : avgOrderCny * rate)}`}</small></div>
        <div><span>关联订单实际 AI Token 成本</span><strong>{yuan(cost)}</strong><small>{useAssumed || billed ? `${n(scopeOrders)} 单关联调用记录` : "累计实际调用记录"} · 按 Token 单价估算</small></div>
        <div><span>平均每单 AI 成本</span><strong>{yuan(avgCost)}</strong><small>单均净贡献 {yuan(netPerOrder)} · 同口径 {n(scopeOrders)} 单</small></div>
      </div>
      <div className="admin-break-even"><div className="admin-panel-heading"><span>保本订单额 <b>{yuan(breakEven)}</b> / 单</span><span>当前覆盖比例 <b>{coverage.toFixed(1)}%</b></span></div><div className="admin-break-track" role="progressbar" aria-label="AI 成本保本覆盖比例" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, coverage)} aria-valuetext={`${coverage.toFixed(1)}%`}><i style={{ width: `${Math.min(100, coverage)}%` }} /></div><p className="admin-muted">毛利覆盖率 = 平台服务费产出 ÷ AI 成本 × 100%；保本订单额按 {(rate * 100).toFixed(0)}% 抽佣核算。</p></div>
    </section>
    <div className="admin-dashboard-columns">
      <section className="admin-panel admin-token-card"><div className="admin-panel-heading"><div><p className="admin-eyebrow">近 7 日</p><h2>每日 Token</h2></div><span className="admin-badge brand">今日实时更新</span></div>
        <div className="admin-token-summary"><div><span>近 7 日总 Token</span><strong>{tok(week.tokens)}</strong></div><div><span>近 7 日估算成本</span><strong>{yuan(week.cost)}</strong></div><div><span>今日已用 Token</span><strong>{tok(today.tokens)}</strong><span className={`admin-badge ${today.tokens > yesterday ? "brand" : "trust"}`}>较昨日 {change}</span></div></div>
        <div className="admin-token-chart" role="img" aria-label="近七日输入与输出 Token 堆叠柱状图">{report.last7Days.map((day, index) => <div key={day.day} className={`admin-token-column${index === report.last7Days.length - 1 ? " is-today" : ""}`} aria-label={`${day.day} 输入 ${n(day.inputTokens)}，输出 ${n(day.outputTokens)}，成本 ${yuan(day.costCny)}`}>
          <b>{tok(day.tokens)}</b><div className="admin-token-well"><div className="admin-token-stack" style={{ height: `${(day.tokens / maxDay) * 100}%` }} title={`输入 ${n(day.inputTokens)} · 输出 ${n(day.outputTokens)}`}><i className="admin-token-output" style={{ height: `${day.tokens ? day.outputTokens / day.tokens * 100 : 0}%` }} /><i className="admin-token-input" style={{ height: `${day.tokens ? day.inputTokens / day.tokens * 100 : 0}%` }} /></div></div><span>{day.day}</span><small>{index === report.last7Days.length - 1 ? "今日" : yuan(day.costCny)}</small>
        </div>)}</div>
        <div className="admin-token-legend"><span><i className="admin-token-input" />输入 Token {week.tokens ? (week.input / week.tokens * 100).toFixed(1) : "0.0"}%</span><span><i className="admin-token-output" />输出 Token {week.tokens ? (week.output / week.tokens * 100).toFixed(1) : "0.0"}%</span></div>
      </section>
      <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">按模型</p><h2>模型用量</h2></div></div>
        <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>模型</th><th>调用</th><th>输入</th><th>输出</th><th>估算成本</th></tr></thead><tbody>{report.byModel.map((row) => <tr key={row.name}><td>{row.name}</td><td>{n(row.calls)}</td><td>{tok(row.inputTokens)}</td><td>{tok(row.outputTokens)}</td><td>{yuan(row.costCny)}</td></tr>)}</tbody></table></div></section>
    </div>
    <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">按功能</p><h2>哪里最费 token</h2></div></div>
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>功能</th><th>成功调用</th><th>回退</th><th>输入</th><th>输出</th><th>估算成本</th></tr></thead><tbody>{report.byFeature.map((row) => <tr key={row.name}><td>{FEATURES[row.name] ?? row.name}</td><td>{n(row.calls)}</td><td>{n(row.fallbacks)}</td><td>{tok(row.inputTokens)}</td><td>{tok(row.outputTokens)}</td><td>{yuan(row.costCny)}</td></tr>)}</tbody></table></div></section>
    <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">估算单价</p><h2>成本怎么算</h2></div></div>
      <p className="admin-muted">{report.pricing.note}（文件：config/llm-pricing.json）</p>
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>模型</th><th>输入 元/百万</th><th>输出 元/百万</th></tr></thead><tbody>{Object.entries(report.pricing.models).map(([name, price]) => <tr key={name}><td>{name}</td><td>{price.input}</td><td>{price.output}</td></tr>)}<tr><td>其他模型（默认）</td><td>{report.pricing.default.input}</td><td>{report.pricing.default.output}</td></tr></tbody></table></div></section>
  </div>;
}
