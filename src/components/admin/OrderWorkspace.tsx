"use client";

import Image from "next/image";
import Link from "next/link";
import { useAdminListBack } from "./AdminListControls";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";
import { AdminTaskReverify } from "./AdminTaskReverify";
import { AdminEvidenceWithdrawAction, AdminReportCorrection, AdminTaskEvidenceSupplement } from "./AdminOrderDomainActions";
import { AdminOrderCancellation } from "./AdminOrderCancellation";
import { AdminFulfillmentSummary } from "./AdminFulfillmentSummary";
import {
  contractStatusLabels, eventLabels, evidenceRoleLabels, evidenceSourceLabels,
  fulfillmentLabels, issueStatusLabels, label, orderSourceLabels,
  orderStatusLabels, reportStatusLabels, taskStatusLabels,
} from "./labels";

type Evidence = { withdrawnAt?: string | null; withdrawalReason?: string | null; id: string; evidenceRole: string; sourceState: string; duplicateFlag: boolean; receivedAt: string; capturedAt: string | null; capturedAtSource: string | null };
type Task = { id: string; code: string; title: string; subjectName: string | null; status: string; fulfillmentState: string; contractVersion: number; submittedAt: string | null; submission: unknown; evidences: Evidence[]; verifications: Array<{ id: string; version: number; fulfillmentState: string; reason: string | null; createdAt: string }>; issues: Array<{ id: string; type: string; status: string; reason: string }>; _count: { trackPoints: number } };
type Visit = { id: string; plannedStart: string | null; plannedEnd: string | null; checkinState: string; checkoutState: string; checkinAt: string | null; checkoutAt: string | null; createdAt: string; tasks: Task[] };
type Order = {
  id: string; source: string; status: string; serviceType: string; district: string | null;
  priceCents: number | null; createdAt: string; ownerConfirmedAt: string | null; providerConfirmedAt: string | null;
  owner: { id: string; displayName: string }; sitter: { id: string; displayName: string } | null;
  provider: { id: string; businessName: string | null; type: string } | null;
  pet: { id: string; name: string; species: string; avatarMediaId: string | null };
  _count: { eventsV13: number; issuesV13: number; complaints: number };
  contracts: Array<{ id: string; version: number; approvalStatus: string; approvedByOwnerAt: string | null; acceptedByProviderAt: string | null; createdAt: string; taskTitles: string[] }>;
  visitsV13: Visit[];
  reportsV13: Array<{ id: string; version: number; status: string; summary: string | null; acceptedAt: string | null; createdAt: string }>;
  billingEntriesV13: Array<{ id: string; feeType: string; grossAmountCents: number; platformFeeCents: number; providerShareCents: number; state: string }>;
};
type Timeline = { eventsV13: Array<{ id: string; eventType: string; traceId: string; createdAt: string }>; issuesV13: Array<{ id: string; type: string; status: string; reason: string }> };
type Contact = { serviceAddress: { label: string | null; city: string | null; district: string | null; detail: string | null }; ownerPhone: string | null; sitterPhone: string | null };

const stages = ["需求资料", "方案确认", "服务方接单", "已确认", "上门照护", "主人验收", "已完成"];
const statusStage: Record<string, number> = {
  DRAFT: 0, NEEDS_INFO: 0, PLAN_REVIEW: 1, PROVIDER_PENDING: 2,
  CONFIRMED: 3, IN_PROGRESS: 4, SUBMITTED: 4, ACCEPTANCE_PENDING: 5,
  COMPLETED: 6, ARCHIVED: 6,
};
const serviceLabels: Record<string, string> = {
  CAT_HOME_VISIT: "宠物上门照护", PET_HOME_VISIT: "宠物上门照护",
  PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗",
};
const visitLabels: Record<string, string> = {
  PENDING: "待提交", LOCATION_PLAUSIBLE: "已提交，在约定区域附近",
  LOCATION_UNVERIFIED: "已提交，位置未核实", LOCATION_FLAGGED: "已提交，位置待核对",
};
const issueTypeLabels: Record<string, string> = {
  MISSING_EVIDENCE: "缺少任务证据", DUPLICATE_MEDIA: "重复影像待复核",
  INCONSISTENT: "记录不一致", LOCATION_FLAGGED: "位置待核对",
  LOCATION_UNVERIFIED: "位置未核实", MANUAL_REVIEW: "人工复核",
  HIGH_RISK_OBSERVATION: "高风险观察", EVIDENCE_CAPTURE_UNAVAILABLE: "采集不可用",
};
const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`;
function asRecord(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function taskNotes(value: unknown) {
  const record = asRecord(value);
  const notes: string[] = [];
  if (typeof record.amountG === "number") notes.push(`喂食量 ${record.amountG} 克`);
  if (typeof record.observation === "string" && record.observation.trim()) notes.push(`现场记录：${record.observation}`);
  const walk = asRecord(record.summary);
  if (typeof walk.durationMinutes === "number") notes.push(`遛狗时长 ${walk.durationMinutes} 分钟`);
  if (typeof walk.distanceM === "number") notes.push(`轨迹距离 ${Math.round(walk.distanceM)} 米`);
  return notes;
}

function EvidenceImage({ orderId, orderStatus, hasAcceptedReport, evidence, onChanged }: { orderId: string; orderStatus: string; hasAcceptedReport: boolean; evidence: Evidence; onChanged: () => void }) {
  const [failed, setFailed] = useState(false);
  const url = `/api/admin/orders/${encodeURIComponent(orderId)}/evidences/${encodeURIComponent(evidence.id)}/preview`;
  return <div className="admin-evidence-card">
    <a href={url} target="_blank" rel="noreferrer" aria-label={`查看${label(evidenceRoleLabels, evidence.evidenceRole, "现场照片")}`}>
      {failed ? <span className="admin-evidence-failed">图片读取失败，点此重试</span> :
        <Image src={url} alt={`${label(evidenceRoleLabels, evidence.evidenceRole, "现场照片")}的水印预览`} width={180} height={120} unoptimized onError={() => setFailed(true)} />}
    </a>
    <strong>{label(evidenceRoleLabels, evidence.evidenceRole, "现场照片")}{evidence.withdrawnAt ? " · 已撤回" : ""}</strong>
    {evidence.withdrawnAt && <small>撤回于 {displayDate(evidence.withdrawnAt)} · {evidence.withdrawalReason || "原因未记录"}；不参与后续核验</small>}
    <small>{label(evidenceSourceLabels, evidence.sourceState, "来源待核实")} · 接收于 {displayDate(evidence.receivedAt)}</small>
    {evidence.capturedAt && <small>设备记录拍摄于 {displayDate(evidence.capturedAt)}</small>}
    {evidence.duplicateFlag && <small className="admin-attention-text">与已有影像重复，待核对</small>}
    {!evidence.withdrawnAt && <AdminEvidenceWithdrawAction orderId={orderId} orderStatus={orderStatus} evidenceId={evidence.id} hasAcceptedReport={hasAcceptedReport} onChanged={onChanged} />}
  </div>;
}

function TaskView({ task, orderId, orderStatus, hasAcceptedReport, onChanged }: { task: Task; orderId: string; orderStatus: string; hasAcceptedReport: boolean; onChanged: () => void }) {
  const notes = taskNotes(task.submission);
  const verification = task.verifications[0];
  return <article className="admin-task-card">
    <div className="admin-panel-heading"><div><strong>{task.title}{task.subjectName ? ` · ${task.subjectName}` : ""}</strong><p className="admin-muted">协议第 {task.contractVersion} 版 · {label(taskStatusLabels, task.status, "状态待核实")}{task.submittedAt ? ` · ${displayDate(task.submittedAt)}` : ""}</p></div><span className="admin-badge">{label(fulfillmentLabels, verification?.fulfillmentState ?? task.fulfillmentState, "待核验")}</span></div>
    {notes.map((note) => <p key={note} className="admin-task-note">{note}</p>)}
    {task._count.trackPoints > 0 && <p className="admin-task-note">定位轨迹已记录 {task._count.trackPoints} 个点；不据此判断已完成照护。</p>}
    {task.evidences.length ? <div className="admin-evidence-grid">{task.evidences.map((evidence) => <EvidenceImage key={evidence.id} orderId={orderId} orderStatus={orderStatus} hasAcceptedReport={hasAcceptedReport} evidence={evidence} onChanged={onChanged} />)}</div> : <p className="admin-muted">本项暂无上传图片；文字或定位任务以提交记录为准。</p>}
    {verification?.reason && <p className="admin-task-note">核验说明：{verification.reason}</p>}
    <AdminTaskEvidenceSupplement key={`supp-${task.id}`} orderId={orderId} orderStatus={orderStatus} taskId={task.id} hasAcceptedReport={hasAcceptedReport} onChanged={onChanged} />
    <AdminTaskReverify key={task.id} orderId={orderId} taskId={task.id} onChanged={onChanged} />
    {task.issues.map((issue) => <p className="admin-alert" key={issue.id}>{label(issueTypeLabels, issue.type, "异常事项")} · {label(issueStatusLabels, issue.status, "待核实")}：{issue.reason}</p>)}
  </article>;
}

function DemoOrderStatusPanel({ id }: { id: string }) {
  const [saved, setSaved] = useState("ACTUAL");
  const [selected, setSelected] = useState("ACTUAL");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<{ status: string; key: string } | null>(null);
  useEffect(() => {
    void adminRequest<{ status: string; updatedAt: string | null }>(`/api/admin/orders/${encodeURIComponent(id)}/demo-status`)
      .then((data) => { setSaved(data.status); setSelected(data.status); setUpdatedAt(data.updatedAt); })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "演示状态加载失败"));
  }, [id]);
  async function save() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (pending.current?.status !== selected) pending.current = { status: selected, key: crypto.randomUUID() };
      const data = await adminRequest<{ status: string; updatedAt: string }>(`/api/admin/orders/${encodeURIComponent(id)}/demo-status`,
        writeRequest({ status: selected, idempotencyKey: pending.current.key }));
      pending.current = null; setSaved(data.status); setUpdatedAt(data.updatedAt);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "演示状态保存失败"); }
    finally { setBusy(false); }
  }
  return <section className="admin-panel"><h2>路演演示进度</h2><p className="admin-muted">演示进度单独留痕，不改变真实订单、任务和双方确认。</p>
    <p className="admin-alert" role="status">当前演示状态：{saved === "ACTUAL" ? "跟随真实状态" : label(orderStatusLabels, saved)}{updatedAt ? ` · ${displayDate(updatedAt)}` : ""}</p>
    <label className="admin-field">选择演示状态<select value={selected} disabled={busy} onChange={(event) => setSelected(event.target.value)}><option value="ACTUAL">跟随真实状态</option>{Object.entries(orderStatusLabels).map(([value, text]) => <option value={value} key={value}>{text}</option>)}</select></label>
    <div className="admin-actions"><button className="admin-button primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? "正在记录" : "记录演示状态"}</button></div>
    {error && <p className="admin-alert error" role="alert">{error}</p>}
  </section>;
}

export function AdminOrderWorkspace({ id, demoAdmin = false }: { id: string; demoAdmin?: boolean }) {
  const [order, setOrder] = useState<Order | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [detail, history] = await Promise.all([
        adminRequest<{ order: Order }>(`/api/admin/orders/${encodeURIComponent(id)}`),
        adminRequest<{ timeline: Timeline }>(`/api/admin/orders/${encodeURIComponent(id)}/timeline`),
      ]);
      setOrder(detail.order); setTimeline(history.timeline);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "订单详情加载失败"); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  async function revealContact() {
    if (contact) { setContact(null); return; }
    setContactBusy(true); setError("");
    try { const data = await adminRequest<{ contact: Contact }>(`/api/admin/orders/${encodeURIComponent(id)}/contact`); setContact(data.contact); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "联系资料读取失败"); }
    finally { setContactBusy(false); }
  }
  const stage = order ? statusStage[order.status] ?? -1 : -1;
  const tasks = order?.visitsV13.flatMap((visit) => visit.tasks) ?? [];
  const backHref = useAdminListBack("/admin/orders");
  const submitted = tasks.filter((task) => task.status === "SUBMITTED").length;
  const imageCount = tasks.reduce((count, task) => count + task.evidences.length, 0);
  const hasAcceptedReport = Boolean(order?.reportsV13.some((report) => report.status === "ACCEPTED"));
  const latestReport = order?.reportsV13[0] ?? null;
  return <><div className="admin-page-heading"><div><Link className="admin-link-button" href={backHref}>← 返回订单列表</Link><p className="admin-eyebrow">订单进度与资料</p><h1>订单详情</h1><p className="admin-muted">订单编号：<span className="admin-order-id">{id}</span></p></div>{order && <span className="admin-badge brand">{label(orderStatusLabels, order.status)}</span>}</div>
    {error && <p className="admin-alert error" role="alert">{error} <button className="admin-link-button" onClick={() => void load()}>重试</button></p>}
    {loading && !order ? <p className="admin-empty">正在加载订单…</p> : order && timeline ? <div className="admin-order-workspace">
      <section className="admin-panel"><div className="admin-panel-heading"><h2>真实业务进度</h2><span className="admin-badge trust">{label(orderStatusLabels, order.status)}</span></div>
        {order.status === "CANCELLED" ? <p className="admin-alert">订单已取消，保留此前的服务及处理记录。</p> : <ol className="admin-order-progress">{stages.map((name, index) => <li className={index < stage ? "done" : index === stage ? "current" : ""} key={name}><span>{index < stage ? "✓" : index + 1}</span><strong>{name}</strong></li>)}</ol>}
        {order.status === "NEEDS_INFO" && <p className="admin-muted">正在补齐本次照护资料；双方确认并接单后才会生成上门任务和现场图片。</p>}
        <div className="admin-stats"><div className="admin-stat"><small>上门次数</small><strong>{order.visitsV13.length}</strong></div><div className="admin-stat"><small>已提交任务</small><strong>{submitted}/{tasks.length}</strong></div><div className="admin-stat"><small>现场图片</small><strong>{imageCount}</strong></div><div className="admin-stat"><small>异常工单</small><strong>{order._count.issuesV13}</strong></div></div>
      </section>
      <div className="admin-workspace-grid"><div className="admin-order-main">
        <section className="admin-panel"><h2>订单概览</h2><div className="admin-order-pet">{order.pet.avatarMediaId && <Image src={`/api/admin/orders/${encodeURIComponent(id)}/pet-avatar`} alt={`${order.pet.name}的照片`} width={64} height={64} unoptimized />}<span>{order.pet.name} · {order.pet.species}</span></div><dl className="admin-kv"><dt>订单编号</dt><dd className="admin-order-id">{order.id}</dd><dt>真实状态</dt><dd>{label(orderStatusLabels, order.status)}</dd><dt>来源</dt><dd>{label(orderSourceLabels, order.source, "其他来源")}</dd><dt>服务类型</dt><dd>{label(serviceLabels, order.serviceType, "其他服务")}</dd><dt>服务区域</dt><dd>{order.district || "待补充"}</dd><dt>主人</dt><dd>{order.owner.displayName}（{shortId(order.owner.id)}）</dd><dt>服务方</dt><dd>{order.provider?.businessName || order.sitter?.displayName || "尚未确定"}</dd><dt>服务报价</dt><dd>{order.priceCents == null ? "待确认" : money(order.priceCents)}</dd><dt>主人确认</dt><dd>{order.ownerConfirmedAt ? displayDate(order.ownerConfirmedAt) : "尚未确认"}</dd><dt>服务方确认</dt><dd>{order.providerConfirmedAt ? displayDate(order.providerConfirmedAt) : "尚未确认"}</dd><dt>创建时间</dt><dd>{displayDate(order.createdAt)}</dd></dl></section>
        <section className="admin-panel"><div className="admin-panel-heading"><h2>服务地址与联系方式</h2><button className="admin-button" disabled={contactBusy} onClick={() => void revealContact()}>{contactBusy ? "正在读取" : contact ? "隐藏资料" : "查看资料并记录操作"}</button></div><p className="admin-muted">仅人工处理订单时按需查看；每次读取都会留下管理员记录。</p>{contact && <dl className="admin-kv"><dt>服务地点</dt><dd>{[contact.serviceAddress.city, contact.serviceAddress.district, contact.serviceAddress.detail].filter(Boolean).join(" ") || "待补充"}</dd><dt>主人电话</dt><dd>{contact.ownerPhone || "未填写"}</dd><dt>服务方电话</dt><dd>{contact.sitterPhone || "未填写"}</dd></dl>}</section>
        <section className="admin-panel"><h2>照护方案与协议版本</h2>{order.contracts.length ? order.contracts.map((contract) => <div className="admin-section" key={contract.id}><strong>第 {contract.version} 版 · {label(contractStatusLabels, contract.approvalStatus, "待核实")}</strong><p className="admin-muted">主人确认：{contract.approvedByOwnerAt ? displayDate(contract.approvedByOwnerAt) : "尚未确认"}；服务方接受：{contract.acceptedByProviderAt ? displayDate(contract.acceptedByProviderAt) : "尚未接受"}</p>{contract.taskTitles.length > 0 && <p>任务：{contract.taskTitles.join("、")}</p>}</div>) : <p className="admin-empty">尚未生成照护方案。</p>}</section>
        <AdminOrderCancellation key={id} orderId={id} onChanged={() => void load()} />
        {demoAdmin && <DemoOrderStatusPanel id={id} />}
        <AdminFulfillmentSummary id={id} />
        <section className="admin-panel"><div className="admin-panel-heading"><h2>上门任务与现场资料</h2><span className="admin-badge">{tasks.length} 项任务 · {imageCount} 张图片</span></div>{order.visitsV13.length ? order.visitsV13.map((visit, index) => <div className="admin-section" key={visit.id}><h3>第 {index + 1} 次上门</h3><p className="admin-muted">计划开始：{visit.plannedStart ? displayDate(visit.plannedStart) : "待确定"} · 签到：{label(visitLabels, visit.checkinState, "状态待核实")}{visit.checkinAt ? `（${displayDate(visit.checkinAt)}）` : ""} · 签退：{label(visitLabels, visit.checkoutState, "状态待核实")}{visit.checkoutAt ? `（${displayDate(visit.checkoutAt)}）` : ""}</p>{visit.tasks.length ? visit.tasks.map((task) => <TaskView task={task} orderId={id} orderStatus={order.status} hasAcceptedReport={hasAcceptedReport} key={task.id} onChanged={() => void load()} />) : <p className="admin-empty">本次上门暂无任务。</p>}</div>) : <p className="admin-empty">服务尚未开始，暂无上门任务和现场图片。</p>}</section>
        <section className="admin-panel"><h2>报告与费用</h2>{order.reportsV13.length ? order.reportsV13.map((report) => <div className="admin-section" key={report.id}><strong>报告第 {report.version} 版 · {label(reportStatusLabels, report.status, "状态待核实")}</strong><p>{report.summary || "报告已保存，暂无文字摘要。"}</p><p className="admin-muted">生成于 {displayDate(report.createdAt)}{report.acceptedAt ? ` · 主人验收于 ${displayDate(report.acceptedAt)}` : ""}</p></div>) : <p className="admin-muted">服务尚未生成报告。</p>}<AdminReportCorrection key={`rep-${latestReport?.version ?? 0}`} orderId={id} orderStatus={order.status} latestVersion={latestReport?.version ?? 0} latestSummary={latestReport?.summary ?? null} hasVisit={order.visitsV13.length > 0} onChanged={() => void load()} />{order.billingEntriesV13.map((entry) => <p className="admin-task-note" key={entry.id}>费用记录：{money(entry.grossAmountCents)} · {entry.state === "SIMULATED" ? "模拟费用，未发生真实扣款" : entry.state === "PAID" ? "已支付记录" : "费用状态待核实"}</p>)}</section>
      </div><div className="admin-order-side">
        <section className="admin-panel"><div className="admin-panel-heading"><h2>订单时间线</h2><button className="admin-button" onClick={() => void load()} disabled={loading}>刷新</button></div>{timeline.eventsV13.length ? <div className="admin-timeline">{timeline.eventsV13.map((event) => <div className="admin-timeline-item" key={event.id}><strong>{label(eventLabels, event.eventType, "系统记录")}</strong><small>{displayDate(event.createdAt)} · 追踪编号 {event.traceId}</small></div>)}</div> : <p className="admin-empty">暂无订单事件。</p>}</section>
        <section className="admin-panel"><h2>异常与售后</h2>{timeline.issuesV13.length ? timeline.issuesV13.map((issue) => <div className="admin-list-item" key={issue.id}><strong>{label(issueTypeLabels, issue.type, "异常事项")} · {label(issueStatusLabels, issue.status, "状态待核实")}</strong><small>{issue.reason}</small></div>) : <p className="admin-muted">暂无履约异常。</p>}<div className="admin-actions"><Link className="admin-button" href={`/admin/complaints?q=${encodeURIComponent(id)}`}>查看关联投诉</Link><Link className="admin-button" href={`/admin/complaints?tab=issues&q=${encodeURIComponent(id)}`}>查看履约工单</Link></div></section>
      </div></div>
    </div> : null}</>;
}
