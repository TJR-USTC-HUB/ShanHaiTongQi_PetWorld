"use client";

import { useEffect, useState } from "react";
import { Button, Card, EmptyState, LoadingState, StatusCard } from "@/components/ui";
import { statusLabel } from "@/lib/status-labels";

type Issue = { id: string; order: { id: string; status: string }; task: { id: string; title: string } | null; type: string; severity: string; status: string; reason: string; resubmissionCount: number; updatedAt: string };
type Timeline = { id: string; status: string; eventsV13: Array<{ id: string; eventType: string; actorId: string | null; payload: unknown; traceId: string; createdAt: string }>; issuesV13: Array<{ id: string; type: string; status: string; reason: string; severity: string; resubmissionCount: number; createdAt: string; updatedAt: string }>; notificationsV13: Array<{ id: string; type: string; priority: string; message: string; issueId: string | null; traceId: string; createdAt: string }>; agentRuns: Array<{ id: string; stage: string; trigger: string; modelMode: string; status: string; degraded: boolean; steps: number; memoryVersion: number; traceId: string; createdAt: string }>; agentToolCalls: Array<{ id: string; runId: string | null; stage: string; toolName: string; durationMs: number | null; isError: boolean; degraded: boolean; traceId: string; createdAt: string; inputRedacted: unknown; outputRedacted: unknown }> };

function date(value: string) { return new Date(value).toLocaleString("zh-CN", { hour12: false }); }
function payloadSummary(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "无输入摘要";
  const keys = Object.keys(value as Record<string, unknown>).filter((key) => !/address|phone|raw|text|location/i.test(key));
  return keys.length ? `字段：${keys.slice(0, 6).join("、")}` : "无输入摘要";
}
function trigger(value: unknown, eventType: string) {
  if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).mode === "real") return "模型触发";
  return eventType.includes("AI") ? "模型触发" : "规则触发";
}

export function AdminChain() {
  const [issues, setIssues] = useState<Issue[]>();
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  async function load() {
    try {
      const response = await fetch("/api/admin/issues", { cache: "no-store" }); const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "工单加载失败"); setIssues(body.data.issues as Issue[]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "工单加载失败"); }
  }
  useEffect(() => { void load(); }, []);
  async function openTimeline(orderId: string) {
    setBusy(orderId); setError("");
    try { const response = await fetch(`/api/admin/orders/${orderId}/timeline`, { cache: "no-store" }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "时间线加载失败"); setTimeline(body.data.timeline as Timeline); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "时间线加载失败"); }
    finally { setBusy(""); }
  }
  async function resolve(issueId: string, orderId: string) {
    setBusy(issueId); setError("");
    try { const response = await fetch(`/api/issues/${issueId}/resolve`, { method: "POST" }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "工单处理失败"); await load(); await openTimeline(orderId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "工单处理失败"); }
    finally { setBusy(""); }
  }
  if (!issues) return error ? <div className="stack"><StatusCard type="error" title="工单加载失败" description={error} action={<Button variant="secondary" onClick={() => { setError(""); void load(); }}>重试</Button>} /></div> : <LoadingState title="正在加载工单与事件" />;
  return <div className="stack" data-testid="admin-chain">
    {error && <StatusCard type="error" title="管理操作没有完成" description={error} />}
    <Card><div className="section-heading"><h2>转人工工单</h2><span className="tag tag-soft">{issues.length} 条</span></div>{issues.length ? <div className="stack" style={{ marginTop: 12 }}>{issues.map((issue) => <div className="history-item" key={issue.id}><strong>{issue.type} · {issue.task?.title ?? "订单级"}</strong><span>{issue.reason} · {statusLabel(issue.status)} · {issue.severity}</span><div><Button variant="secondary" onClick={() => void openTimeline(issue.order.id)} disabled={busy === issue.order.id}>查看订单时间线</Button>{issue.status !== "RESOLVED" && <Button variant="trust" onClick={() => void resolve(issue.id, issue.order.id)} disabled={busy === issue.id}>标记已处理</Button>}</div></div>)}</div> : <EmptyState title="暂无转人工工单" description="规则核验产生的工单会出现在这里。" />}</Card>
    {timeline && <Card><div className="section-heading"><h2>订单事件与 Agent 动作</h2><button className="text-button" onClick={() => setTimeline(null)}>关闭</button></div><p className="muted">订单 {timeline.id.slice(-8)} · 当前状态 {statusLabel(timeline.status)}</p><div className="stack">{timeline.agentRuns.map((run) => <div className="history-item" key={run.id}><strong>AI {run.stage} · {run.modelMode === "model" ? "模型" : "规则"}{run.degraded ? " · 已降级" : ""}</strong><span>{run.trigger} · {statusLabel(run.status)} · steps {run.steps} · memory v{run.memoryVersion} · trace_id {run.traceId}</span></div>)}{timeline.agentToolCalls.map((call) => <div className="history-item" key={call.id}><strong>{call.toolName} · {call.isError ? "失败" : "完成"}</strong><span>{date(call.createdAt)} · {call.stage} · trace_id {call.traceId}</span><span className="muted">输入和输出已脱敏；产生记录：{call.id.slice(-8)} · {call.degraded ? "规则降级" : "运行路径"}</span></div>)}{timeline.eventsV13.map((event) => <div className="history-item" key={event.id}><strong>{event.eventType}</strong><span>{date(event.createdAt)} · trace_id {event.traceId}</span><span className="muted">输入摘要：{payloadSummary(event.payload)} · 产生记录：{event.id.slice(-8)} · {trigger(event.payload, event.eventType)}</span></div>)}{timeline.issuesV13.map((issue) => <div className="history-item" key={issue.id}><strong>工单 {issue.type} · {statusLabel(issue.status)}</strong><span>{issue.reason} · 补证 {issue.resubmissionCount} 次 · {date(issue.updatedAt)}</span></div>)}{timeline.notificationsV13.map((notification) => <div className="history-item" key={notification.id}><strong>通知 {notification.type} · {notification.priority}</strong><span>{notification.message} · trace_id {notification.traceId}</span></div>)}</div></Card>}
  </div>;
}
