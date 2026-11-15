"use client";

import { useEffect, useState } from "react";
import { Card, ErrorState, LoadingState } from "@/components/ui";

type Metrics = { toolCalls: number; successfulToolCalls: number; toolSuccessRate: number; issues: number; humanIssues: number; reports: number; completeReports: number; reportCompleteness: number; orders: number; modelRuns: number; degradedRuns: number; ruleFallbackRate: number };

export function AdminMetrics() {
  const [metrics, setMetrics] = useState<Metrics>(); const [error, setError] = useState("");
  useEffect(() => { let active = true; const load = () => fetch("/api/admin/metrics", { cache: "no-store" }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "岗位看板加载失败"); if (active) setMetrics(body.data.metrics as Metrics); }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "岗位看板加载失败"); }); void load(); const timer = window.setInterval(load, 3000); return () => { active = false; window.clearInterval(timer); }; }, []);
  if (error) return <ErrorState title={error} />;
  if (!metrics) return <LoadingState title="正在加载岗位看板" />;
  return <Card data-testid="admin-metrics"><div className="section-heading"><h2>岗位看板</h2><span className="tag tag-soft">数据库实时统计</span></div><div className="metric-grid"><p><strong>{metrics.orders}</strong><span>订单数</span></p><p><strong>{metrics.toolCalls}</strong><span>工具调用</span></p><p><strong>{metrics.successfulToolCalls}</strong><span>成功调用</span></p><p><strong>{metrics.humanIssues}</strong><span>转人工异常</span></p><p><strong>{metrics.completeReports}</strong><span>可回查报告</span></p><p><strong>{metrics.degradedRuns}</strong><span>规则降级次数</span></p></div><p className="muted">工具成功率：{(metrics.toolSuccessRate * 100).toFixed(1)}% · 报告完整率：{(metrics.reportCompleteness * 100).toFixed(1)}% · 模型降级比例：{(metrics.ruleFallbackRate * 100).toFixed(1)}%</p></Card>;
}
