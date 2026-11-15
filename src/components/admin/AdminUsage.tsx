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
    <section className="admin-panel" data-testid="usage-assumed"><div className="admin-panel-heading"><div><p className="admin-eyebrow">假设每单收入</p><h2>每单 {yuan(report.assumed.revenuePerOrderCny)} 的投入产出比</h2></div><span className="admin-badge">假设值（config/llm-pricing.json）</span></div>
      <table className="admin-table"><thead><tr><th>口径</th><th>订单数</th><th>产出（假设）</th><th>投入（AI 估算成本）</th><th>平均每单成本</th><th>每单净收益</th><th>投入产出比</th></tr></thead><tbody>
        {([["全部有 AI 调用的订单（含测试、未完成）", report.assumed.allOrders], ["已完成/已归档的订单", report.assumed.completedOrders]] as const).map(([label, row]) => <tr key={label}><td>{label}</td><td>{row.orders}</td><td>{yuan(row.revenueCny)}</td><td>{yuan(row.costCny)}</td><td>{yuan(row.avgCostCny)}</td><td style={{ color: row.netPerOrderCny >= 0 ? "#2f6b2f" : "#b5442e" }}>{yuan(row.netPerOrderCny)}</td><td><b data-testid="usage-assumed-ratio">{row.ratio === null ? "—" : `${row.ratio.toFixed(2)} 倍`}</b></td></tr>)}
      </tbody></table>
      <p className="admin-muted" style={{ marginTop: 10 }}>投入产出比 = 每单假设收入 ÷ 平均每单 AI 成本；大于 1 倍表示每单收入能覆盖模型成本。只算 token 成本（估算单价），不含服务器和人工。</p>
    </section>
    <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">投入产出（估算）</p><h2>投入产出比</h2></div><span className="admin-badge">平台费为模拟数据</span></div>
      <div className="admin-dashboard-rates">
        <div><strong>{yuan(roi.revenueCny)}</strong><span>产出：平台费（{roi.billedOrders} 个已计费订单，模拟）</span></div>
        <div><strong>{yuan(roi.costCny)}</strong><span>投入：这些订单的 AI 估算成本</span></div>
        <div><strong data-testid="usage-roi">{roi.ratio === null ? "—" : `${roi.ratio.toFixed(1)} 倍`}</strong><span>投入产出比（产出 ÷ 投入）</span></div>
        <div><strong>{roi.breakEvenOrderCny === null ? "—" : yuan(roi.breakEvenOrderCny)}</strong><span>保本订单金额：平台费（{Math.round(roi.commissionRate * 100)}%）刚好覆盖平均每单 AI 成本</span></div>
        <div><strong>{roi.avgGrossCents ? yuan(roi.avgGrossCents / 100) : "—"}</strong><span>已计费订单平均金额</span></div>
      </div>
      <p className="admin-muted" style={{ marginTop: 10 }}>说明：产出只算平台费（模拟，没有真实收款）；投入只算模型 token 的估算成本，未含服务器、人工审核等其他成本。数据含大量测试订单，仅供量级参考。</p>
    </section>
    <div className="admin-dashboard-columns">
      <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">近 7 日</p><h2>每日 token</h2></div></div>
        <div className="admin-bars">{report.last7Days.map((day) => <div key={day.day} className="admin-bar-row"><span>{day.day}</span><div className="admin-bar-track"><i style={{ width: `${Math.max(2, (day.tokens / maxDay) * 100)}%` }} /></div><b>{tok(day.tokens)}</b><small>{yuan(day.costCny)}</small></div>)}</div></section>
      <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">按模型</p><h2>模型用量</h2></div></div>
        <table className="admin-table"><thead><tr><th>模型</th><th>调用</th><th>输入</th><th>输出</th><th>估算成本</th></tr></thead><tbody>{report.byModel.map((row) => <tr key={row.name}><td>{row.name}</td><td>{n(row.calls)}</td><td>{tok(row.inputTokens)}</td><td>{tok(row.outputTokens)}</td><td>{yuan(row.costCny)}</td></tr>)}</tbody></table></section>
    </div>
    <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">按功能</p><h2>哪里最费 token</h2></div></div>
      <table className="admin-table"><thead><tr><th>功能</th><th>成功调用</th><th>回退</th><th>输入</th><th>输出</th><th>估算成本</th></tr></thead><tbody>{report.byFeature.map((row) => <tr key={row.name}><td>{FEATURES[row.name] ?? row.name}</td><td>{n(row.calls)}</td><td>{n(row.fallbacks)}</td><td>{tok(row.inputTokens)}</td><td>{tok(row.outputTokens)}</td><td>{yuan(row.costCny)}</td></tr>)}</tbody></table></section>
    <section className="admin-panel"><div className="admin-panel-heading"><div><p className="admin-eyebrow">估算单价</p><h2>成本怎么算</h2></div></div>
      <p className="admin-muted">{report.pricing.note}（文件：config/llm-pricing.json）</p>
      <table className="admin-table"><thead><tr><th>模型</th><th>输入 元/百万</th><th>输出 元/百万</th></tr></thead><tbody>{Object.entries(report.pricing.models).map(([name, price]) => <tr key={name}><td>{name}</td><td>{price.input}</td><td>{price.output}</td></tr>)}<tr><td>其他模型（默认）</td><td>{report.pricing.default.input}</td><td>{report.pricing.default.output}</td></tr></tbody></table></section>
  </div>;
}
