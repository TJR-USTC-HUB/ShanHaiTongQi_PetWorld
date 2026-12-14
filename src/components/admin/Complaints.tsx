"use client";

import { AdminListControls, AdminSortHeader, useAdminListBack, listConfig, useAdminList, createdDateFields } from "./AdminListControls";
import { useAdminCollection } from "./useAdminCollection";
import { AdminPager, useAdminPage } from "./AdminPager";
import { AdminBatchToolbar, AdminSelectCell, AdminSelectHeader, type BatchResultSummary } from "./AdminBatchToolbar";
import { useAdminSelection } from "./useAdminSelection";
import { batchAcceptComplaints } from "./adminBatchActions";

import Link from "next/link";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";
import { contractStatusLabels, eventLabels, evidenceRoleLabels, evidenceSourceLabels, fulfillmentLabels, issueStatusLabels as sharedIssueStatusLabels, label, orderSourceLabels, orderStatusLabels, reportStatusLabels, taskStatusLabels } from "./labels";
import "./admin-domain-lists.css";

type ComplaintStatus = "SUBMITTED" | "IN_PROGRESS" | "WAITING_RESPONDENT" | "WAITING_COMPLAINANT" | "ANSWERED" | "CLOSED" | "WITHDRAWN";
type ComplaintSummary = { id: string; complaintNo: string; orderId: string; complainantRole: "OWNER" | "SITTER"; category: string; priority: "NORMAL" | "HIGH"; status: ComplaintStatus; assigneeAdminId?: string | null; acceptDueAt?: string | null; respondDueAt?: string | null; createdAt: string; updatedAt?: string };
type RefundAvailability = { orderId: string; simulated: true; notice: string; paidCents: number; refundedCents: number; pendingReservedCents: number; reservableCents: number; alreadyRefunded: boolean; complaintRefundCents: number; complaintRefundState: string };
type ComplaintMessage = { id: string; senderType: string; body: string; mediaIds?: string[]; internal: boolean; aiDraft: boolean; createdAt: string };
type OrderMaterials = { order?: { id: string; status: string; source: string; priceCents: number; paidCents: number } | null; contracts?: Array<{ id: string; version: number; approvalStatus: string }>; visits?: Array<{ id: string; checkinState: string; checkoutState: string }>; tasks?: Array<{ id: string; title: string; status: string; fulfillmentState: string; contractVersion: number }>; evidences?: Array<{ id: string; taskId: string; evidenceRole: string; sourceState: string; receivedAt: string }>; verifications?: Array<{ id: string; taskId: string; fulfillmentState: string; ruleFindings: unknown; reason: string }>; issues?: Array<{ id: string; type: string; status: string; reason: string }>; reports?: Array<{ id: string; version: number; status: string }>; events?: Array<{ id: string; eventType: string; createdAt: string }> };
type Complaint = ComplaintSummary & { description: string; mediaIds?: string[]; requestedResolution?: string | null; complainantUserId: string; respondentUserId: string; verdict?: string | null; resolutionType?: string | null; refundCents?: number | null; refundState?: string | null; reopenCount: number; answeredAt?: string | null; closedAt?: string | null; messages: ComplaintMessage[]; orderMaterials: OrderMaterials; refundAvailability: RefundAvailability };
const statusLabels: Record<ComplaintStatus, string> = { SUBMITTED: "待受理", IN_PROGRESS: "处理中", WAITING_RESPONDENT: "等待对方说明", WAITING_COMPLAINANT: "等待投诉人补充", ANSWERED: "已答复", CLOSED: "已结案", WITHDRAWN: "已撤回" };
const categoryLabels: Record<string, string> = { SERVICE_INCOMPLETE: "服务未完成或缩水", EVIDENCE_MISMATCH: "证据与实际不符", LATE_OR_ABSENT: "迟到或未上门", PET_ABNORMAL: "宠物出现异常", FEE_DISPUTE: "费用争议", COMMUNICATION: "沟通与态度", OTHER: "其他" };
const verdictLabels = { UPHELD: "成立", PARTLY_UPHELD: "部分成立", NOT_UPHELD: "不成立" };
const resolutionLabels = { REFUND_FULL: "全额退款", REFUND_PARTIAL: "部分退款", REDO: "重新服务", EXPLAIN_ONLY: "仅说明" };
function category(value: string) { return categoryLabels[value] || value; }
function due(value?: string | null) { if (!value) return "—"; const hours = Math.ceil((new Date(value).getTime() - Date.now()) / 3600000); return hours < 0 ? `已超时 ${Math.abs(hours)} 小时` : `剩余 ${hours} 小时`; }
function ComplaintImages({ complaintId, ids, prefix }: { complaintId: string; ids?: string[]; prefix: string }) {
  if (!Array.isArray(ids) || !ids.length) return null;
  return <div className="admin-evidence-grid">{ids.map((id, index) => {
    const url = `/api/admin/complaints/${encodeURIComponent(complaintId)}/media/${encodeURIComponent(id)}`;
    return <a className="admin-evidence-card" href={url} target="_blank" rel="noreferrer" key={id} aria-label={`查看${prefix}第 ${index + 1} 张图片`}>
      <Image src={url} alt={`${prefix}第 ${index + 1} 张图片`} width={180} height={120} unoptimized />
      <strong>{prefix}第 {index + 1} 张</strong>
    </a>;
  })}</div>;
}
function OrderEvidence({ orderId, evidence }: { orderId: string; evidence: { id: string; evidenceRole: string; sourceState: string } }) {
  const url = `/api/admin/orders/${encodeURIComponent(orderId)}/evidences/${encodeURIComponent(evidence.id)}/preview`;
  return <a className="admin-evidence-card" href={url} target="_blank" rel="noreferrer" aria-label="查看订单现场图片">
    <Image src={url} alt="关联订单现场图片" width={150} height={100} unoptimized />
    <strong>{label(evidenceRoleLabels, evidence.evidenceRole, "现场图片")}</strong>
    <small>{label(evidenceSourceLabels, evidence.sourceState, "来源待核实")}</small>
  </a>;
}

const config = listConfig({
  path: "/api/admin/complaints", key: "complaints", sorts: ["priority", "status", "createdAt", "updatedAt"],
  fields: [
    { name: "q", label: "搜索投诉", placeholder: "订单号或投诉编号" },
    { name: "status", label: "投诉状态", options: statusLabels },
    { name: "priority", label: "优先级", options: { HIGH: "高优先级", NORMAL: "普通" } },
    ...createdDateFields,
  ],
});

export function ComplaintsList({ initialTab, initialQuery = "", demoAdmin = false, canAccept = true }: { initialTab: "complaints" | "issues"; initialQuery?: string; demoAdmin?: boolean; canAccept?: boolean }) {
  const list = useAdminList<ComplaintSummary>(config, initialTab === "complaints");
  const { items, total, loading, page, setPage, error } = list;
  const selectableIds = useMemo(
    () => items.filter((item) => item.status === "SUBMITTED").map((item) => item.id),
    [items],
  );
  const selectionResetKey = `${list.page}|${list.pageSize}|${list.sortBy ?? ""}|${list.sortDir}|${JSON.stringify(list.filters)}`;
  const selection = useAdminSelection(selectableIds, selectionResetKey);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [batchSummary, setBatchSummary] = useState<BatchResultSummary | null>(null);

  async function runBatchAccept() {
    if (!canAccept || batchBusy || selection.selectedIds.length === 0) return;
    setBatchBusy(true);
    setBatchError("");
    setBatchSummary(null);
    try {
      const summary = await batchAcceptComplaints(selection.selectedIds);
      setBatchSummary(summary);
      selection.clear();
      list.refresh();
    } catch (batchErr) {
      setBatchError(batchErr instanceof Error ? batchErr.message : "批量受理失败");
    } finally {
      setBatchBusy(false);
    }
  }

  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">售后处理</p><h1>{initialTab === "issues" ? "履约异常" : "售后投诉"}</h1><p className="admin-muted">用户投诉与履约异常分开处理，决定和依据均留痕。</p></div></div>
    <nav className="admin-tabs" aria-label="售后分类"><Link className={`admin-tab${initialTab === "complaints" ? " active" : ""}`} href="/admin/complaints">用户投诉</Link><Link className={`admin-tab${initialTab === "issues" ? " active" : ""}`} href="/admin/complaints?tab=issues">履约异常</Link></nav>
    {initialTab === "issues" ? <IssuesBoard initialQuery={initialQuery} demoAdmin={demoAdmin} /> : <section className="admin-panel"><div className="admin-panel-heading"><h2>投诉队列</h2><span className="admin-muted">当前筛选 {total} 件</span></div>
      <AdminListControls
        list={list}
        trailing={canAccept ? (
          <AdminBatchToolbar
            selectedCount={selection.selectedCount}
            busy={batchBusy}
            reason=""
            onReasonChange={() => undefined}
            requireReason={false}
            onClear={selection.clear}
            primaryLabel="批量受理"
            onPrimary={() => void runBatchAccept()}
            summary={batchSummary}
            error={batchError}
            notice={selection.selectedCount > 0 ? "仅对待受理投诉生效；结案/退款仍在详情页处理。" : undefined}
          />
        ) : undefined}
      />
      {error && <p className="admin-alert error" role="alert">{error}</p>}<div className="admin-table-wrap"><table className="admin-table"><thead><tr>
          {canAccept && (
            <AdminSelectHeader
              checked={selection.allPageSelected}
              indeterminate={selection.somePageSelected}
              disabled={batchBusy || loading || selectableIds.length === 0}
              onChange={selection.togglePage}
              label="全选本页待受理"
            />
          )}
          <th>编号</th>
          <th>类型</th>
          <th>订单</th>
          <th>投诉人</th>
          <AdminSortHeader field="priority" label="优先级" list={list} />
          <AdminSortHeader field="status" label="状态" list={list} />
          <th>处理人</th>
          <th>时限</th>
          <AdminSortHeader field="createdAt" label="创建时间" list={list} />
          <AdminSortHeader field="updatedAt" label="更新时间" list={list} />
        </tr></thead><tbody>
          {items.map((item) => {
            const canSelect = item.status === "SUBMITTED";
            return (
              <tr key={item.id}>
                {canAccept && (
                  canSelect ? (
                    <AdminSelectCell
                      checked={selection.isSelected(item.id)}
                      disabled={batchBusy}
                      onChange={() => selection.toggle(item.id)}
                      label={`选择 ${item.complaintNo}`}
                    />
                  ) : (
                    <td className="admin-select-col" aria-hidden="true" />
                  )
                )}
                <td><Link href={list.detailHref(`/admin/complaints/${encodeURIComponent(item.id)}`)}>{item.complaintNo}</Link></td>
                <td>{category(item.category)}</td>
                <td>{shortId(item.orderId)}</td>
                <td>{item.complainantRole === "OWNER" ? "宠主" : "宠托师"}</td>
                <td><span className={`admin-badge ${item.priority === "HIGH" ? "danger" : ""}`}>{item.priority === "HIGH" ? "高" : "普通"}</span></td>
                <td>{statusLabels[item.status] || item.status}</td>
                <td>{item.assigneeAdminId ? shortId(item.assigneeAdminId) : "未指派"}</td>
                <td className={item.status === "SUBMITTED" && item.acceptDueAt && new Date(item.acceptDueAt).getTime() < Date.now() ? "admin-overdue" : ""}>{due(item.status === "SUBMITTED" ? item.acceptDueAt : item.respondDueAt)}</td>
                <td>{displayDate(item.createdAt)}</td>
                <td>{displayDate(item.updatedAt)}</td>
              </tr>
            );
          })}
        </tbody></table></div>
        {loading ? <p className="admin-empty" role="status">正在加载投诉…</p> : !items.length && !error && <p className="admin-empty">当前筛选下没有投诉。</p>}
      <AdminPager total={total} page={page} onPageChange={setPage} pageSize={list.pageSize} onPageSizeChange={list.setPageSize} disabled={loading || batchBusy} />
    </section>}
  </>;
}

export function ComplaintDetail({ id, demoAdmin = false }: { id: string; demoAdmin?: boolean }) {
  const backHref = useAdminListBack("/admin/complaints");
  const [complaint, setComplaint] = useState<Complaint | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [message, setMessage] = useState("");
  const [internal, setInternal] = useState(false);
  const [requestMessage, setRequestMessage] = useState("");
  const [verdict, setVerdict] = useState<keyof typeof verdictLabels>("PARTLY_UPHELD");
  const [resolutionType, setResolutionType] = useState<keyof typeof resolutionLabels>("EXPLAIN_ONLY");
  const [refundYuan, setRefundYuan] = useState("");
  const [reply, setReply] = useState("");
  const pendingKey = useRef<{ signature: string; key: string } | null>(null);
  const load = useCallback(async (revealSensitive = false) => {
    setLoading(true); setError("");
    try { const data = await adminRequest<{ complaint: Complaint }>(`/api/admin/complaints/${encodeURIComponent(id)}${revealSensitive ? "?revealSensitive=1" : ""}`); setComplaint(data.complaint); setRevealed(revealSensitive); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "投诉详情加载失败"); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  async function perform(path: string, body: object, success: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError(""); setNotice("");
    try {
      const signature = `${path}:${JSON.stringify(body)}`;
      if (pendingKey.current?.signature !== signature) pendingKey.current = { signature, key: crypto.randomUUID() };
      const idempotencyKey = pendingKey.current.key;
      await adminRequest(`/api/admin/complaints/${encodeURIComponent(id)}/${path}`, { ...writeRequest({ ...body, idempotencyKey }), headers: { "content-type": "application/json", "Idempotency-Key": idempotencyKey } });
      pendingKey.current = null; setNotice(success); await load(false); return true;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "处理没有完成"); return false; }
    finally { setBusy(false); }
  }
  async function sendMessage() { if (!demoAdmin && !message.trim()) return; if (await perform("messages", { body: message.trim() || "路演演示：已记录后台消息。", internal }, internal ? "内部备注已保存" : "消息已发送")) setMessage(""); }
  async function executeRefund() {
    if (busy) return;
    const amount = complaint?.refundAvailability?.complaintRefundCents ?? 0;
    const expected = complaint?.refundCents ?? 0;
    if (amount <= 0 || amount !== expected) { setError("退款预留金额不一致，请刷新后重试"); return; }
    if (await perform("refund", {}, "模拟返还已入账")) setRefundYuan("");
  }
  async function requestInfo(target: "RESPONDENT" | "COMPLAINANT") { if (!demoAdmin && !requestMessage.trim()) { setError("请填写需要补充的内容"); return; } if (await perform("request", { target, message: requestMessage.trim() || "路演演示：请补充说明。" }, "补充请求已发送")) setRequestMessage(""); }
  async function resolve() {
    if (!demoAdmin && !reply.trim()) { setError("请填写给双方的答复"); return; }
    const refundNeeded = resolutionType === "REFUND_FULL" || resolutionType === "REFUND_PARTIAL";
    if (refundNeeded && !/^\d+(?:\.\d{1,2})?$/.test(refundYuan.trim())) { setError("请填写有效的退款金额，最多两位小数"); return; }
    const refundCents = refundNeeded && /^\d+(?:\.\d{1,2})?$/.test(refundYuan.trim()) ? Math.round(Number(refundYuan) * 100) : 0;
    const availability = complaint?.refundAvailability;
    if (refundNeeded) {
      if (!availability || availability.paidCents <= 0) { setError("订单没有已确认的模拟支付，不能记录退款处理"); return; }
      if (refundCents <= 0) { setError("退款金额必须大于 0"); return; }
      if (refundCents > availability.reservableCents) { setError(`退款金额不能超过可退余额：¥${(availability.reservableCents / 100).toFixed(2)}`); return; }
      if (resolutionType === "REFUND_FULL" && refundCents !== availability.paidCents) { setError("全额退款金额必须等于订单已付金额"); return; }
    }
    if (await perform("resolve", { verdict, resolutionType, refundCents, reply: reply.trim() || "路演演示：已记录人工处理结论。" }, "处理结论已保存并答复")) setReply("");
  }

  return <><div className="admin-page-heading"><div><Link className="admin-link-button" href={backHref}>← 返回投诉队列</Link><p className="admin-eyebrow">投诉详情</p><h1>{complaint ? `${complaint.complaintNo} · ${category(complaint.category)}` : "投诉详情"}</h1><p className="admin-muted">人工核对材料、沟通并记录处理依据。</p></div>{complaint && <span className={`admin-badge ${complaint.priority === "HIGH" ? "danger" : "brand"}`}>{statusLabels[complaint.status] || complaint.status}</span>}</div>
    {error && <p className="admin-alert error" role="alert">{error}</p>}{notice && <p className="admin-alert" role="status">{notice}</p>}{loading && !complaint ? <p className="admin-empty">正在加载投诉…</p> : !complaint ? <button className="admin-button" onClick={() => void load()}>重试</button> : <div className="admin-complaint-grid"><div>
      <section className="admin-panel"><div className="admin-panel-heading"><h2>投诉内容</h2><button type="button" className="admin-link-button" disabled={loading} onClick={() => void load(!revealed)}>{revealed ? "隐藏原文" : "查看原文"}</button></div><p className="admin-muted">敏感信息默认遮挡；查看原文会记录管理员操作。</p><p style={{ margin: "12px 0", whiteSpace: "pre-wrap" }}>{complaint.description}</p><dl className="admin-kv"><dt>订单</dt><dd>{shortId(complaint.orderId)}</dd><dt>投诉人</dt><dd>{complaint.complainantRole === "OWNER" ? "宠主" : "宠托师"}</dd><dt>期望处理</dt><dd>{complaint.requestedResolution || "未填写"}</dd><dt>提交</dt><dd>{displayDate(complaint.createdAt)}</dd><dt>受理时限</dt><dd>{due(complaint.acceptDueAt)}</dd></dl>{complaint.category === "PET_ABNORMAL" && <p className="admin-alert error" style={{ marginTop: 14 }}>宠物异常需要人工关注；后台不作医疗判断，必要时建议联系兽医。</p>}{complaint.mediaIds?.length ? <><p className="admin-muted" style={{ marginTop: 12 }}>投诉附图 {complaint.mediaIds.length} 张；点击图片可查看完整内容。</p><ComplaintImages complaintId={id} ids={complaint.mediaIds} prefix="投诉附图" /></> : null}</section>
      <section className="admin-panel"><h2>关联订单材料</h2><div className="admin-list" style={{ marginTop: 12 }}><div className="admin-list-item"><strong>订单 {shortId(complaint.orderMaterials?.order?.id)}</strong><small>状态 {label(orderStatusLabels, complaint.orderMaterials?.order?.status, "状态待核实")} · 来源 {label(orderSourceLabels, complaint.orderMaterials?.order?.source, "来源待核实")}</small></div><details className="admin-list-item"><summary>协议 {complaint.orderMaterials?.contracts?.length ?? 0} 版 · 任务 {complaint.orderMaterials?.tasks?.length ?? 0} 项</summary>{complaint.orderMaterials?.contracts?.map((item) => <p key={item.id}>协议第 {item.version} 版 · {label(contractStatusLabels, item.approvalStatus, "状态待核实")}</p>)}{complaint.orderMaterials?.tasks?.map((item) => <p key={item.id}>{item.title} · {label(taskStatusLabels, item.status, "状态待核实")} · {label(fulfillmentLabels, item.fulfillmentState, "待核验")}</p>)}</details><details className="admin-list-item"><summary>证据 {complaint.orderMaterials?.evidences?.length ?? 0} 件 · 核验 {complaint.orderMaterials?.verifications?.length ?? 0} 条</summary>{complaint.orderMaterials?.evidences?.length ? <div className="admin-evidence-grid">{complaint.orderMaterials.evidences.map((item) => <OrderEvidence key={item.id} orderId={complaint.orderId} evidence={item} />)}</div> : <p>暂无现场图片。</p>}{complaint.orderMaterials?.verifications?.map((item) => <p key={item.id}>核验 {shortId(item.id)} · {label(fulfillmentLabels, item.fulfillmentState, "待核验")} · {item.reason}</p>)}</details><details className="admin-list-item"><summary>工单 {complaint.orderMaterials?.issues?.length ?? 0} 件 · 报告 {complaint.orderMaterials?.reports?.length ?? 0} 版</summary>{complaint.orderMaterials?.issues?.map((item) => <p key={item.id}>{issueType(item.type)} · {label(sharedIssueStatusLabels, item.status, "状态待核实")} · {item.reason}</p>)}{complaint.orderMaterials?.reports?.map((item) => <p key={item.id}>报告第 {item.version} 版 · {label(reportStatusLabels, item.status, "状态待核实")}</p>)}</details><details className="admin-list-item"><summary>订单事件 {complaint.orderMaterials?.events?.length ?? 0} 条</summary>{complaint.orderMaterials?.events?.map((item) => <p key={item.id}>{displayDate(item.createdAt)} · {label(eventLabels, item.eventType, "系统记录")}</p>)}</details></div></section>
    </div><section className="admin-panel"><h2>沟通与备注</h2><div style={{ marginTop: 14 }}>{complaint.messages.length ? complaint.messages.map((item) => <div className={`admin-message${item.internal ? " internal" : item.senderType === "ADMIN" ? " admin-out" : ""}`} key={item.id}><strong>{item.internal ? "内部备注" : item.senderType === "ADMIN" ? "管理员答复" : item.senderType === "SYSTEM" ? "系统" : "当事人"}</strong><span className="admin-muted"> · {displayDate(item.createdAt)}</span><p>{item.body}</p><ComplaintImages complaintId={id} ids={item.mediaIds} prefix="消息附图" /></div>) : <p className="admin-empty">暂无消息。</p>}</div><label className="admin-field" style={{ marginTop: 16 }}>输入消息或内部备注<textarea value={message} onChange={(event) => setMessage(event.target.value)} placeholder="填写需发送的内容" /></label><label style={{ display: "flex", gap: 8, alignItems: "center", margin: "10px 0", fontSize: 13 }}><input type="checkbox" checked={internal} onChange={(event) => setInternal(event.target.checked)} />仅管理员可见的内部备注</label><button className="admin-button primary" disabled={busy || (!demoAdmin && (!message.trim() || ["CLOSED", "WITHDRAWN"].includes(complaint.status)))} onClick={() => void sendMessage()}>{internal ? "保存内部备注" : "发送消息"}</button></section>
    <section className="admin-panel"><h2>人工处理</h2>{demoAdmin && <p className="admin-alert" role="status">路演演示：可直接处理并记录操作；退款仅为模拟待执行，不发生资金变动。</p>}<p className="admin-muted">AI 处理建议尚未开放；所有结论由管理员确认。</p>{(() => { const a = complaint.refundAvailability; const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`; const canExecute = a.simulated && a.paidCents > 0 && complaint.refundState === "PENDING" && a.complaintRefundCents > 0; return <div className="admin-section" style={{ marginTop: 13 }}><h3>模拟退款额度</h3><p className="admin-muted">{a.notice}；所有数值均按分换算显示。</p><dl className="admin-kv"><dt>订单实付（模拟）</dt><dd>{money(a.paidCents)}</dd><dt>已返还</dt><dd>{money(a.refundedCents)}</dd><dt>其他预留</dt><dd>{money(a.pendingReservedCents)}</dd><dt>本次预留</dt><dd>{money(a.complaintRefundCents)}（{a.complaintRefundState}）</dd><dt>可退余额</dt><dd>{money(a.reservableCents)}</dd></dl>{a.paidCents <= 0 && <p className="admin-alert error" style={{ marginTop: 10 }}>订单没有已确认的模拟支付，退款不可用。</p>}{complaint.refundState === "PENDING" && <p className="admin-alert" role="status" style={{ marginTop: 10 }}>退款已批准 {money(a.complaintRefundCents)}，尚未入账；点击下方按钮执行模拟返还。</p>}{complaint.refundState === "DONE" && <p className="admin-alert" role="status" style={{ marginTop: 10 }}>模拟返还已入账 {money(a.complaintRefundCents)}，账务结果不可回退。</p>}<p className="admin-muted" style={{ marginTop: 8 }}>保存结论只预留额度，执行返还才增加站内模拟余额；不涉及真实付款。</p>{complaint.refundState === "PENDING" && <div className="admin-actions" style={{ marginTop: 10 }}><button className="admin-button trust" disabled={busy || !canExecute} onClick={() => void executeRefund()}>执行模拟返还</button></div>}</div>; })()}<div className="admin-section" style={{ marginTop: 13 }}><p>当前状态：<strong>{statusLabels[complaint.status] || complaint.status}</strong></p>{(demoAdmin || complaint.status === "SUBMITTED") && <button className="admin-button trust" style={{ marginTop: 10 }} disabled={busy || complaint.refundState === "DONE"} onClick={() => void perform("accept", {}, "已受理并指派给当前管理员")}>受理投诉</button>}</div><div className="admin-section"><h3>请求补充</h3><label className="admin-field">请说明需要的材料<textarea value={requestMessage} disabled={busy} onChange={(event) => setRequestMessage(event.target.value)} placeholder="写明希望对方说明什么" /></label><div className="admin-actions" style={{ marginTop: 10 }}><button className="admin-button" disabled={busy || complaint.refundState === "DONE" || (!demoAdmin && (!requestMessage.trim() || ["SUBMITTED", "ANSWERED", "CLOSED", "WITHDRAWN"].includes(complaint.status)))} onClick={() => void requestInfo("RESPONDENT")}>请对方说明</button><button className="admin-button" disabled={busy || complaint.refundState === "DONE" || (!demoAdmin && (!requestMessage.trim() || ["SUBMITTED", "ANSWERED", "CLOSED", "WITHDRAWN"].includes(complaint.status)))} onClick={() => void requestInfo("COMPLAINANT")}>请投诉人补充</button></div></div><div className="admin-section"><h3>处理结论</h3><div className="admin-form" style={{ marginTop: 10 }}><label className="admin-field">结论<select value={verdict} onChange={(event) => setVerdict(event.target.value as keyof typeof verdictLabels)}>{Object.entries(verdictLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><label className="admin-field">处理方式<select value={resolutionType} onChange={(event) => setResolutionType(event.target.value as keyof typeof resolutionLabels)}>{Object.entries(resolutionLabels).map(([value, label]) => <option value={value} key={value} disabled={!demoAdmin && value.startsWith("REFUND") && (complaint.orderMaterials?.order?.paidCents ?? 0) <= 0}>{label}</option>)}</select></label><p className="admin-muted">订单已付（模拟）¥{((complaint.refundAvailability?.paidCents ?? complaint.orderMaterials?.order?.paidCents ?? 0) / 100).toFixed(2)}；可退余额 ¥{((complaint.refundAvailability?.reservableCents ?? 0) / 100).toFixed(2)}；{demoAdmin ? "退款在路演中仅作模拟记录，真实资金校验对演示管理员同样生效。" : "没有已付金额时退款选项不可选。"}</p>{resolutionType.startsWith("REFUND") && <label className="admin-field">退款金额（元）<input inputMode="decimal" value={refundYuan} onChange={(event) => setRefundYuan(event.target.value)} placeholder="0.00" /></label>}<label className="admin-field">给双方的答复<textarea value={reply} onChange={(event) => setReply(event.target.value)} placeholder="写清依据和后续处理" /></label><button className="admin-button primary" disabled={busy || complaint.refundState === "DONE" || (!demoAdmin && (!reply.trim() || ["SUBMITTED", "ANSWERED", "CLOSED", "WITHDRAWN"].includes(complaint.status)))} onClick={() => void resolve()}>提交人工结论</button><p className="admin-muted">提交结论只预留退款额度，需在当日额度区执行返还后才入账；全程不涉及真实付款。</p></div></div></section></div>}
  </>;
}

type Issue = { id: string; orderId?: string; order?: { id: string; status: string }; task?: { id: string; title: string } | null; type: string; severity?: string; priority?: string; status: string; reason: string; resolution?: unknown; resubmissionCount?: number; updatedAt: string; createdAt: string };
function isDemoIssue(issue: Issue) { return Boolean(issue.resolution && typeof issue.resolution === "object" && !Array.isArray(issue.resolution) && "demoOverride" in issue.resolution && issue.resolution.demoOverride); }
type Timeline = { id: string; status: string; eventsV13?: Array<{ id: string; eventType: string; traceId: string; createdAt: string }>; issuesV13?: Array<{ id: string; type: string; status: string; reason: string }>; notificationsV13?: Array<{ id: string; type: string; priority: string; message: string }> };
const issueTypeLabels: Record<string, string> = { DUPLICATE_MEDIA: "重复影像待复核", MISSING_EVIDENCE: "缺少任务证据", LOCATION_FLAGGED: "位置待核对", LOCATION_UNVERIFIED: "位置未核实", INCONSISTENT: "记录不一致", HIGH_RISK_OBSERVATION: "高风险观察", MANUAL_REVIEW: "人工复核" };
const issueStatusLabels: Record<string, string> = { OPEN: "待处理", HUMAN_REVIEW: "待人工复核", WAITING_RESUBMISSION: "等待补证", RESOLVED: "已处理" };
function issueType(value: string) { return issueTypeLabels[value] || "其他异常"; }
function issueStatus(value: string) { return issueStatusLabels[value] || "状态待核实"; }

function IssuesBoard({ initialQuery = "", demoAdmin = false }: { initialQuery?: string; demoAdmin?: boolean }) {
  const [selected, setSelected] = useState<Issue | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [reason, setReason] = useState("");
  const [search, setSearch] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pendingKey = useRef<{ signature: string; key: string } | null>(null);
  const { rows: issues, loading, error: listError, refresh: load } = useAdminCollection<Issue>(`/api/admin/issues?q=${encodeURIComponent(query)}`, "issues");
  const [ascending, setAscending] = useState(false);
  const timelineRequest = useRef(0);
  async function open(issue: Issue) {
    const request = ++timelineRequest.current;
    setSelected(issue); setTimeline(null); setError("");
    const orderId = issue.order?.id ?? issue.orderId;
    if (!orderId) return;
    try { const data = await adminRequest<{ timeline: Timeline }>(`/api/admin/orders/${encodeURIComponent(orderId)}/timeline`); if (request === timelineRequest.current) setTimeline(data.timeline); }
    catch (reason) { if (request === timelineRequest.current) setError(reason instanceof Error ? reason.message : "订单材料加载失败"); }
  }
  async function resolve(decision: "RESOLVED" | "WAITING_RESUBMISSION") {
    if (!selected || (!demoAdmin && !reason.trim())) return;
    setBusy(true); setError(""); setNotice("");
    try { const payload = { reason: reason.trim(), decision }; const signature = `${selected.id}:${JSON.stringify(payload)}`; if (pendingKey.current?.signature !== signature) pendingKey.current = { signature, key: crypto.randomUUID() }; const idempotencyKey = pendingKey.current.key; await adminRequest(`/api/admin/issues/${encodeURIComponent(selected.id)}/resolve`, { ...writeRequest({ ...payload, idempotencyKey }), headers: { "content-type": "application/json", "Idempotency-Key": idempotencyKey } }); pendingKey.current = null; setNotice(decision === "RESOLVED" ? demoAdmin ? "演示工单已处理；任务核验未改变" : "已记录人工处理结论" : "已请求补充证据"); setSelected(null); setTimeline(null); setReason(""); load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "工单处理失败"); }
    finally { setBusy(false); }
  }
  const { page, setPage, items: pageIssues, pageSize, setPageSize } = useAdminPage(issues, JSON.stringify([query, ascending]),
    (a, b) => (ascending ? 1 : -1) * a.updatedAt.localeCompare(b.updatedAt));
  const columns = [{ title: "待人工复核", items: pageIssues.filter((item) => !["WAITING_RESUBMISSION", "RESOLVED"].includes(item.status)) }, { title: "等待补证", items: pageIssues.filter((item) => item.status === "WAITING_RESUBMISSION") }, { title: "已处理", items: pageIssues.filter((item) => item.status === "RESOLVED") }];
  return <><form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); }}><input aria-label="搜索订单、工单或任务" placeholder="搜索订单号、工单号或任务" value={search} onChange={(event) => setSearch(event.target.value)} /><button className="admin-button" type="submit">搜索</button><button className="admin-button" type="button" onClick={load}>刷新</button><button className="admin-button" type="button" onClick={() => { setSearch(""); setQuery(""); load(); }}>重置筛选</button><button className="admin-button" type="button" onClick={() => setAscending(!ascending)}>更新时间{ascending ? " ↑ 升序" : " ↓ 降序"}</button></form>{(error || listError) && <p className="admin-alert error" role="alert">{error || listError}</p>}{notice && <p className="admin-alert" role="status">{notice}</p>}{loading ? <p className="admin-empty">正在加载履约异常…</p> : <div className="admin-issue-board">{columns.map((column) => <section className="admin-issue-column" key={column.title}><div className="admin-panel-heading"><h2>{column.title}</h2><span className="admin-badge">{column.items.length}</span></div>{column.items.length ? column.items.map((issue) => <article className="admin-issue-card" key={issue.id}><span className={`admin-badge ${issue.severity === "HIGH" || issue.priority === "HIGH" ? "danger" : "attention"}`}>{issueStatus(issue.status)}</span>{isDemoIssue(issue) && <span className="admin-badge">路演演示</span>}<strong>{issueType(issue.type)} · {issue.task?.title || "订单级"}</strong><p>{issue.reason}</p><p>订单 {shortId(issue.order?.id ?? issue.orderId)} · {displayDate(issue.updatedAt)}</p><button className="admin-link-button" type="button" onClick={() => void open(issue)}>查看订单与处理 →</button></article>) : <p className="admin-empty">暂无工单。</p>}</section>)}</div>}
    <AdminPager total={issues.length} page={page} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={setPageSize} disabled={loading} totalLabel="接口返回" />
    {selected && <section className="admin-panel" style={{ marginTop: 16 }}><div className="admin-panel-heading"><h2>工单 {shortId(selected.id)} · {issueType(selected.type)}</h2><button className="admin-link-button" onClick={() => { timelineRequest.current++; setSelected(null); setTimeline(null); }}>关闭</button></div><p>{selected.reason}</p><Link className="admin-link-button" href={`/admin/orders/${encodeURIComponent(selected.order?.id ?? selected.orderId ?? "")}`}>查看订单进度与现场图片 →</Link><p className="admin-muted">状态 {issueStatus(selected.status)} · 补证 {selected.resubmissionCount ?? 0} 次</p>{demoAdmin && <p className="admin-alert" role="status">演示处理只更新工单，不会将任务核验为已完成。</p>}{timeline && <details className="admin-section" style={{ marginTop: 14 }} open><summary>订单事件 {timeline.eventsV13?.length ?? 0} 条、关联工单 {timeline.issuesV13?.length ?? 0} 件</summary><div className="admin-timeline" style={{ marginTop: 14 }}>{timeline.eventsV13?.map((item) => <div className="admin-timeline-item" key={item.id}><strong>{label(eventLabels, item.eventType, "系统记录")}</strong><small>{displayDate(item.createdAt)} · 追踪编号 {item.traceId}</small></div>)}</div></details>}{(demoAdmin || selected.status !== "RESOLVED") && <div className="admin-section"><label className="admin-field">人工处理依据<textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="写明核对结果或需要补充的材料" /></label><div className="admin-actions" style={{ marginTop: 10 }}><button className="admin-button" disabled={busy || (!demoAdmin && !reason.trim())} onClick={() => void resolve("WAITING_RESUBMISSION")}>请求补证</button><button className="admin-button trust" disabled={busy || (!demoAdmin && !reason.trim())} onClick={() => void resolve("RESOLVED")}>记录已处理</button></div></div>}</section>}
  </>;
}
