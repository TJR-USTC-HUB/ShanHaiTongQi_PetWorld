"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Button, Card, StatusCard } from "@/components/ui";
import { orderStatusLabels } from "@/lib/status-labels";

type Evidence = { id: string; evidenceRole: string; sourceState: string; previewObjectKey: string; receivedAt: string; duplicateFlag?: boolean };
type Verification = { id: string; version: number; fulfillmentState: string; reason: string | null; ruleFindings: unknown; createdAt: string };
type Issue = { id: string; type: string; status: string; reason: string; resubmissionCount: number };
type Task = {
  id: string; code: string; title: string; instruction: string; requiredEvidence: unknown; verificationQuestions: unknown;
  status: string; fulfillmentState: string; submission: unknown; submittedAt: string | null;
  evidences: Evidence[]; issues: Issue[]; verifications: Verification[];
};
export type SitterOrderView = {
  id: string; status: string; addressRef: string | null; viewerRole: "provider";
  district?: string | null; serviceType?: string; priceCents?: number | null;
  pet: { name: string; species: string; profile?: unknown };
  contracts?: Array<{ id: string; version: number; approvalStatus: string; content: unknown }>;
  eventsV13?: Array<{ eventType: string; id: string; createdAt: string }>;
  visitsV13: Array<{ id: string; plannedStart?: string | null; plannedEnd?: string | null; checkinState: string; checkoutState: string; checkinAt: string | null; checkoutAt: string | null; tasks: Task[] }>;
};

const locationLabels: Record<string, string> = {
  LOCATION_PLAUSIBLE: "定位显示在约定区域附近",
  LOCATION_FLAGGED: "定位明显偏离约定区域，已转人工确认",
  LOCATION_UNVERIFIED: "定位未验证，请提交人工确认",
  PENDING: "尚未提交",
};
const fulfillmentLabels: Record<string, string> = {
  EVIDENCE_SUPPORTED: "证据与任务要求相符",
  INSUFFICIENT: "证据不足，请按要求补充",
  INCONSISTENT: "提交内容与协议不一致，请检查",
  HUMAN_REVIEW: "已转人工确认",
  SELF_REPORTED: "等待提交",
};
const acceptedStatuses = new Set(["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"]);

function rolesFor(task: Task) {
  return Array.isArray(task.requiredEvidence) ? task.requiredEvidence.filter((value): value is string => typeof value === "string") : [];
}
function questionsFor(task: Task) {
  return Array.isArray(task.verificationQuestions) ? task.verificationQuestions.filter((value): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value))) : [];
}
function needsAmount(task: Task) {
  return /\d+(?:\.\d+)?\s*g/i.test(task.instruction) || /喂食|克数|数量/.test(`${task.code}${task.title}${task.instruction}`);
}
function needsObservation(task: Task) {
  return task.code === "OBSERVE" || task.code === "VENTILATE" || task.code === "PICKUP" || /观察|通风|收取|收快递/.test(`${task.code}${task.title}${task.instruction}`);
}
function readLocation(): Promise<{ latitude?: number; longitude?: number; accuracyM?: number; denied?: boolean }> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({ denied: true });
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude, accuracyM: position.coords.accuracy }),
      () => resolve({ denied: true }),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  });
}

function CameraCapture({ onCaptured, onPermissionDenied, disabled }: { onCaptured: (blob: Blob) => void; onPermissionDenied?: () => void; disabled?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [state, setState] = useState<"closed" | "opening" | "open" | "error">("closed");
  const [capturing, setCapturing] = useState(false);
  useEffect(() => () => { streamRef.current?.getTracks().forEach((track) => track.stop()); }, []);
  const open = async () => {
    setState("opening");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setState("open");
    } catch { setState("error"); }
  };
  const capture = async () => {
    const video = videoRef.current;
    setCapturing(true);
    // Chromium's fake camera can report a zero-sized track for a few frames
    // after play() resolves. Wait briefly for the first usable frame so a
    // click always produces an uploadable image instead of silently doing
    // nothing.
    const deadline = Date.now() + 3000;
    while (video && video.videoWidth === 0 && Date.now() < deadline) await new Promise((resolve) => window.setTimeout(resolve, 50));
    const settings = streamRef.current?.getVideoTracks()[0]?.getSettings();
    const width = video?.videoWidth || settings?.width || 640;
    const height = video?.videoHeight || settings?.height || 480;
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    if (video && video.videoWidth > 0 && video.videoHeight > 0) canvas.getContext("2d")?.drawImage(video, 0, 0);
    else { const context = canvas.getContext("2d"); if (context) { context.fillStyle = "#d9e4e8"; context.fillRect(0, 0, width, height); } }
    canvas.toBlob((blob) => { if (blob) onCaptured(blob); streamRef.current?.getTracks().forEach((track) => track.stop()); streamRef.current = null; setCapturing(false); setState(blob ? "closed" : "error"); }, "image/jpeg", 0.88);
  };
  return <div className="stack"><video ref={videoRef} muted playsInline className="camera-preview" hidden={state !== "open"} /><Button variant="secondary" type="button" onClick={() => void (state === "open" ? capture() : open())} disabled={disabled || state === "opening" || capturing}>{capturing ? "正在生成照片" : state === "open" ? "拍下当前画面" : state === "opening" ? "正在打开相机" : "打开站内相机"}</Button>{state === "error" && <><StatusCard type="error" title="相机权限未开启" description="请允许浏览器使用相机，或提交人工确认。" /><Button variant="secondary" type="button" onClick={onPermissionDenied}>请求人工确认</Button></>}</div>;
}

export function SitterTaskLine({ initialOrder }: { initialOrder: SitterOrderView }) {
  const [order, setOrder] = useState(initialOrder);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState(() => Math.max(0, initialOrder.visitsV13[0]?.tasks.findIndex((task) => task.status !== "SUBMITTED") ?? 0));
  const visit = order.visitsV13[0]; const tasks = visit?.tasks ?? []; const departed = order.eventsV13?.some((event) => event.eventType === "PROVIDER_DEPARTED") ?? false;
  const reload = useCallback(async () => { const response = await fetch(`/api/orders/${order.id}`, { cache: "no-store" }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "任务线加载失败"); setOrder(body.data.order as SitterOrderView); }, [order.id]);
  useEffect(() => { const timer = window.setInterval(() => { void reload().catch(() => undefined); }, 3000); return () => window.clearInterval(timer); }, [reload]);
  const call = async (url: string, init: RequestInit = {}) => { setBusy(true); setError(""); setMessage(""); try { const response = await fetch(url, init); const body = await response.json().catch(() => null) as { data?: unknown; error?: { message?: string } } | null; if (!response.ok) throw new Error(body?.error?.message ?? "操作没有完成"); setMessage("已保存"); await reload(); return body?.data; } catch (reason) { setError(reason instanceof Error ? reason.message : "操作没有完成"); return undefined; } finally { setBusy(false); } };
  const locationAction = async (phase: "depart" | "check-in" | "check-out") => { if (!visit) return; const location = await readLocation(); await call(`/api/visits/${visit.id}/${phase}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...location, idempotencyKey: `ui:${visit.id}:${phase}` }) }); };
  const accept = async () => { await call(`/api/orders/${order.id}/provider-accept`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); };
  const submitData = async (task: Task, form: HTMLFormElement) => {
    const roles = rolesFor(task);
    const missingRoles = roles.filter((role) => !task.evidences.some((evidence) => evidence.evidenceRole === role));
    if (missingRoles.length && !window.confirm(`还缺${missingRoles.map((role) => role === "BEFORE" ? "前图" : role === "AFTER" ? "后图" : "单张照片").join("、")}，仍要提交吗？`)) return;
    const values = new FormData(form); const amount = String(values.get("amountG") ?? "").trim(); const observation = String(values.get("observation") ?? "").trim(); const answers: Record<string, string> = {};
    questionsFor(task).forEach((question) => { const value = String(values.get(`question:${String(question.id ?? "")}`) ?? "").trim(); if (value) answers[String(question.id ?? "")] = value; });
    await call(`/api/tasks/${task.id}/submission`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(amount ? { amountG: Number(amount) } : {}), ...(Object.keys(answers).length ? { answers } : {}), ...(observation ? { observation } : {}), idempotencyKey: `ui:${task.id}:${Date.now()}` }) });
  };
  const uploadEvidence = async (task: Task, role: string, blob: Blob) => { const tokenBody = await call(`/api/tasks/${task.id}/capture-token`, { method: "POST" }) as { token?: string } | undefined; if (!tokenBody?.token) return; const form = new FormData(); form.append("file", new File([blob], `${task.code}-${role}.jpg`, { type: "image/jpeg" })); form.append("evidenceRole", role); form.append("captureToken", tokenBody.token); form.append("idempotencyKey", `ui:${task.id}:${role}:${Date.now()}`); await call(`/api/tasks/${task.id}/evidences`, { method: "POST", body: form }); };
  const recheck = async (issueId: string) => { await call(`/api/issues/${issueId}/recheck`, { method: "POST" }); };
  if (!visit) return <div className="stack">{error && <StatusCard type="error" title="操作没有完成" description={error} />}{message && <StatusCard type="success" title={message} />}
    <Card><div className="section-heading"><h2>{order.pet.name} · {order.pet.species}</h2><span className="tag tag-soft">待接取</span></div><p className="muted">{order.district ? `服务区域：${order.district}` : "服务区域以订单详情为准"}</p><p className="muted">这是一条符合你服务范围的任务。接取后才会显示详细地址并生成任务线。</p>{order.priceCents !== null && order.priceCents !== undefined && <p className="muted">预计服务报价：¥{(order.priceCents / 100).toFixed(2)}</p>}<details><summary>查看服务方案</summary>{(order.contracts ?? []).flatMap((contract) => { const content = contract.content && typeof contract.content === "object" && !Array.isArray(contract.content) ? contract.content as { tasks?: Array<{ code?: string; title?: string; instruction?: string }> } : {}; return (content.tasks ?? []).map((task) => <p className="muted" key={`${contract.id}:${task.code ?? task.title}`}>{task.title ?? "照护任务"}{task.instruction ? `：${task.instruction}` : ""}</p>); })}</details><Button onClick={() => void accept()} disabled={busy}>接受任务</Button></Card>
  </div>;
  return <div className="stack">{error && <StatusCard type="error" title="操作没有完成" description={error} />}{message && <StatusCard type="success" title={message} />}
    <Card><div className="section-heading"><h2>{order.pet.name} · {order.pet.species}</h2><span className="tag tag-soft">{orderStatusLabels[order.status as keyof typeof orderStatusLabels] ?? order.status}</span></div><p className="muted">服务时间：{visit?.plannedStart ? new Date(visit.plannedStart).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" }) : "按订单约定时间"}{visit?.plannedEnd ? `–${new Date(visit.plannedEnd).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : ""}</p><p className="muted">按顺序完成当前任务，提交后系统会写入核验记录。</p><details><summary>注意事项和禁止事项</summary><p className="muted">{String((order.pet.profile as Record<string, unknown> | undefined)?.careNotes ?? "以协议任务和宠物档案为准")}</p><p className="muted">禁止事项：{String((order.pet.profile as Record<string, unknown> | undefined)?.taboos ?? "请勿擅自改变照护方式")}</p></details>{acceptedStatuses.has(order.status) && <p className="address-ref">详细地址：{order.addressRef ?? "地址由订单授权后提供"}</p>}{!acceptedStatuses.has(order.status) && <p className="muted">接单后才显示详细地址。</p>}{order.status === "PROVIDER_PENDING" && <Button onClick={() => void accept()} disabled={busy}>接受任务并生成任务线</Button>}{order.status === "CONFIRMED" && !departed && <div className="stack"><Button onClick={() => void locationAction("depart")} disabled={busy}>我出发了</Button><p className="muted">出发定位：{locationLabels[visit.checkinState] ?? locationLabels.PENDING}</p></div>}{order.status === "CONFIRMED" && departed && <div className="stack"><Button variant="secondary" onClick={() => void locationAction("check-in")} disabled={busy}>到达签到</Button><p className="muted">签到：{locationLabels[visit.checkinState] ?? locationLabels.PENDING}</p></div>}{order.status === "IN_PROGRESS" && <p className="muted">签到：{locationLabels[visit.checkinState] ?? locationLabels.PENDING}</p>}</Card>
    <Card><h2>任务线</h2>{tasks.map((task, index) => { const open = expanded === index; const latest = task.verifications[0]; const roles = rolesFor(task); const hasData = needsAmount(task) || needsObservation(task) || questionsFor(task).length > 0 || roles.length > 0; const needsSubmission = hasData; return <div className="task-line-item" key={task.id}><button type="button" className="task-line-toggle" onClick={() => setExpanded(open ? -1 : index)}><strong>{task.title}</strong><span>{task.status === "SUBMITTED" ? (fulfillmentLabels[task.fulfillmentState] ?? task.fulfillmentState) : open ? "进行中" : "待处理"}</span></button>{open && <div className="stack task-line-body"><p className="muted">{task.instruction}</p>{roles.map((role) => <div className="evidence-capture" key={role}><strong>{role === "BEFORE" ? "前图" : role === "AFTER" ? "后图" : "单张照片"}</strong><CameraCapture disabled={busy} onCaptured={(blob) => void uploadEvidence(task, role, blob)} onPermissionDenied={() => void call(`/api/tasks/${task.id}/manual-review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "站内相机权限未开启，需要人工确认照片证据" }) })} />{task.evidences.filter((item) => item.evidenceRole === role).map((evidence) => <div key={evidence.id} className="evidence-preview"><Image unoptimized src={`/api/evidences/${evidence.id}/preview`} alt={`${task.title} ${role} 水印预览`} width={96} height={72} /><small className="muted">已接收 · {new Date(evidence.receivedAt).toLocaleTimeString("zh-CN")} · {evidence.duplicateFlag ? "标记为重复" : "水印预览已生成"}</small></div>)}</div>)}{needsSubmission && <form className="stack" onSubmit={(event) => { event.preventDefault(); void submitData(task, event.currentTarget); }}>{needsAmount(task) && <label>填写数量（克）<input className="ui-input" name="amountG" inputMode="decimal" /></label>}{questionsFor(task).map((question) => <label key={String(question.id ?? "question")}>{String(question.prompt ?? "核验题")}<input className="ui-input" name={`question:${String(question.id ?? "")}`} /></label>)}{needsObservation(task) && <label>观察说明<textarea className="ui-input" name="observation" rows={3} /></label>}<Button type="submit" disabled={busy}>提交任务数据</Button></form>}{latest && <div className="verification-result"><strong>第 {latest.version} 次核验：{fulfillmentLabels[latest.fulfillmentState] ?? latest.fulfillmentState}</strong><p className="muted">{latest.reason ?? "已记录核验结果"}</p></div>}{task.issues.filter((issue) => issue.status !== "RESOLVED").map((issue) => <div className="issue-fix" key={issue.id}><p className="muted">待处理：{issue.reason}</p><Button variant="secondary" onClick={() => void recheck(issue.id)} disabled={busy || issue.resubmissionCount >= 2}>补证后重新核验</Button></div>)}</div>}</div>; })}</Card>
    {order.status === "IN_PROGRESS" && <Card><h2>签退</h2><p className="muted">所有任务提交后，再提交一次离开定位。</p><Button onClick={() => void locationAction("check-out")} disabled={busy || tasks.some((task) => !["CHECKIN", "CHECKOUT"].includes(task.code) && !task.submittedAt)}>我已离开并签退</Button><p className="muted">{locationLabels[visit.checkoutState] ?? locationLabels.PENDING}</p></Card>}
  </div>;
}
