"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { Button, Card, EmptyState, ErrorState, LoadingState, StatusCard } from "@/components/ui";
import { acceptanceBlockLabel, isAcceptanceBlockingIssue, type AcceptanceBlocker } from "@/lib/contracts";
import { billingStateLabels, fulfillmentStateLabels, issueStatusLabels, reportStatusLabels, taskStatusLabels } from "@/lib/status-labels";

type Evidence = { id: string; evidenceRole: string; sourceState: string; sha256: string; duplicateFlag: boolean; receivedAt: string };
type Verification = { id: string; version: number; fulfillmentState: string; ruleFindings: unknown; reason: string | null; recommendedAction: string | null; createdAt: string };
type Issue = { id: string; type: string; severity: string; status: string; reason: string; resolution: unknown; resubmissionCount: number; createdAt: string; updatedAt: string; taskId?: string | null };
type Task = { id: string; title: string; code: string; status: string; fulfillmentState: string; evidences: Evidence[]; verifications: Verification[]; issues: Issue[] };
type ReportItem = { taskId: string; evidenceIds: string[]; verificationIds: string[]; issueIds: string[]; fulfillmentState: string; note?: string };
type Report = { id: string; orderId: string; contractVersion: number; snapshot: { items: ReportItem[]; state: string; generatedAt: string; summary?: string; generationMode?: "model" | "rule" }; status: string; version: number; acceptedAt: string | null };
type Billing = { id: string; feeType: string; grossAmountCents: number; platformFeeCents: number; state: string; createdAt: string };
type Acceptance = { blocked: boolean; blockers: AcceptanceBlocker[] };
type Details = { report: Report | null; tasks: Task[]; billing: Billing[]; orderIssues?: Issue[]; acceptance?: Acceptance };

function date(value: string) { return new Date(value).toLocaleString("zh-CN", { hour12: false }); }
function findings(value: unknown) { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }

export function OrderReportDetails({ id }: { id: string }) {
  const [details, setDetails] = useState<Details>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError("");
    try {
      const response = await fetch(`/api/orders/${id}/reports/details`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "报告加载失败");
      setDetails(body.data.details as Details);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "报告加载失败");
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const itemByTask = useMemo(() => new Map((details?.report?.snapshot.items ?? []).map((item) => [item.taskId, item])), [details]);
  const acceptance = details?.acceptance;
  const blocked = Boolean(acceptance?.blocked);
  const blockers = acceptance?.blockers ?? [];
  async function accept() {
    if (!details?.report) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/reports/${details.report.id}/accept`, { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "验收没有保存");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "验收没有保存");
    } finally { setBusy(false); }
  }

  if (error && !details) return <ErrorState title={error} />;
  if (!details) return <LoadingState title="正在加载报告" />;
  const report = details.report;
  const orderIssues = details.orderIssues ?? [];
  return <div className="stack" data-testid="order-report-details">
    {report ? <Card>
      <div className="section-heading"><h2>服务报告 v{report.version}</h2><span className="tag tag-soft">{reportStatusLabels[report.status as keyof typeof reportStatusLabels] ?? report.status}</span></div>
      <p className="muted">协议版本 v{report.contractVersion} · 生成于 {date(report.snapshot.generatedAt)}</p>
      {report.snapshot.summary && <p className="muted">{report.snapshot.summary}</p>}
      {report.snapshot.generationMode && <span className="tag tag-soft">{report.snapshot.generationMode === "model" ? "模型摘要" : "规则摘要"}</span>}
      {blocked && report.status !== "ACCEPTED" && <StatusCard type="error" title="工单处理后可整单验收" description={blockers.map((item) => `${acceptanceBlockLabel(item.type)}：${item.reason}${item.taskTitle ? `（${item.taskTitle}）` : ""}`).join("；")} />}
      {report.status !== "ACCEPTED" && <Button onClick={() => void accept()} disabled={busy || blocked}>{blocked ? "工单处理后可验收" : "确认验收"}</Button>}
      {report.status === "ACCEPTED" && report.acceptedAt && <p className="muted">验收时间：{date(report.acceptedAt)}</p>}
      {error && <StatusCard type="error" title="操作没有完成" description={error} />}
    </Card> : <Card><EmptyState title="报告尚未生成" description="服务进行中也可以先查看任务、证据和核验结果；宠托师签退后会生成报告，主人再进行验收。" /></Card>}
    {orderIssues.length > 0 && <Card>
      <h2>订单级工单</h2>
      <div className="stack" style={{ marginTop: 12 }}>
        {orderIssues.map((issue) => <div className="issue-row" key={issue.id}>
          <span className="tag tag-soft">{issueStatusLabels[issue.status as keyof typeof issueStatusLabels] ?? issue.status}</span>
          <span>{isAcceptanceBlockingIssue(issue) ? "阻断整单验收 · " : "可见不阻断 · "}{issue.reason}</span>
        </div>)}
      </div>
    </Card>}
    <Card>
      <h2>任务与证据</h2>
      <div className="stack" style={{ marginTop: 12 }}>
        {details.tasks.map((task) => {
          const item = itemByTask.get(task.id);
          const latest = task.verifications.at(-1);
          const open = expanded === task.id;
          return <div className="history-item" key={task.id}>
            <button className="text-button" type="button" onClick={() => setExpanded(open ? null : task.id)} aria-expanded={open}>
              <strong>{task.title}</strong><span>{fulfillmentStateLabels[(item?.fulfillmentState ?? task.fulfillmentState) as keyof typeof fulfillmentStateLabels] ?? item?.fulfillmentState ?? task.fulfillmentState} · {taskStatusLabels[task.status as keyof typeof taskStatusLabels] ?? task.status}</span>
            </button>
            {open && <div className="stack" style={{ marginTop: 10 }}>
              {latest && <p className="muted">核验 v{latest.version}：{fulfillmentStateLabels[latest.fulfillmentState as keyof typeof fulfillmentStateLabels] ?? latest.fulfillmentState}{latest.reason ? ` · ${latest.reason}` : ""}</p>}
              {findings(latest?.ruleFindings).map((finding) => <p className="muted" key={finding}>规则记录：{finding}</p>)}
              {task.evidences.length ? task.evidences.map((evidence) => <div className="evidence-row" key={evidence.id}>
                <a href={`/api/evidences/${evidence.id}/preview`} target="_blank" rel="noreferrer"><Image width={96} height={72} unoptimized style={{ objectFit: "cover", borderRadius: 8 }} src={`/api/evidences/${evidence.id}/preview`} alt={`${task.title} ${evidence.evidenceRole} 水印图`} /></a>
                <span className="muted">{evidence.evidenceRole} · 接收于 {date(evidence.receivedAt)}{evidence.duplicateFlag ? " · 已标记重复" : ""}</span>
              </div>) : <p className="muted">没有照片证据，使用任务提交记录核验。</p>}
              {task.issues.length ? <div className="stack">{task.issues.map((issue) => <div className="issue-row" key={issue.id}><span className="tag tag-soft">{issueStatusLabels[issue.status as keyof typeof issueStatusLabels] ?? issue.status}</span><span>{isAcceptanceBlockingIssue(issue) ? "阻断整单验收 · " : issue.status !== "RESOLVED" ? "可见不阻断 · " : ""}{issue.reason}</span>{issue.resolution !== null && issue.resolution !== undefined && <span className="muted">处理记录已保存</span>}</div>)}</div> : <p className="muted">没有关联工单。</p>}
              {task.verifications.length > 1 && <details><summary>查看历史核验（{task.verifications.length - 1} 条）</summary>{task.verifications.slice(0, -1).map((verification) => <p className="muted" key={verification.id}>v{verification.version} · {fulfillmentStateLabels[verification.fulfillmentState as keyof typeof fulfillmentStateLabels] ?? verification.fulfillmentState} · {date(verification.createdAt)}</p>)}</details>}
            </div>}
          </div>;
        })}
      </div>
    </Card>
    {details.billing.length > 0 && <Card><h2>平台费用</h2>{details.billing.map((fee) => <p className="muted" key={fee.id}>{fee.feeType === "TOOL_FEE" ? "商家工具费" : "平台撮合佣金"} · ¥{(fee.platformFeeCents / 100).toFixed(2)} · {billingStateLabels[fee.state as keyof typeof billingStateLabels] ?? fee.state}</p>)}</Card>}
  </div>;
}
