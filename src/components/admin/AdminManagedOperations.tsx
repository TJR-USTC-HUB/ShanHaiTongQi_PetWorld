"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminRequest, displayDate } from "./client";

type ActionFieldType = "text" | "textarea" | "number" | "datetime-local" | "select" | "json";
interface ActionField { key: string; label: string; type: ActionFieldType; required?: boolean; options?: Array<{ value: string; label: string }> }
interface ActionDescriptor { key: string; label: string; description: string; fields: ActionField[]; href?: string }

interface UploadRule { targetLabel: string; inferKey: string; fields: ActionField[]; hint: string }

const UPLOAD_RULES: Record<string, UploadRule> = {
  media: { targetLabel: "用户 ID（ownerUserId）", inferKey: "ownerId", hint: "媒体归属用户；可选绑定宠物与可见性。原始文件不可覆盖。", fields: [
    { key: "petId", label: "绑定宠物 ID（可选）", type: "text" },
    { key: "visibility", label: "可见性", type: "select", options: [{ value: "PRIVATE", label: "私密" }, { value: "PUBLIC", label: "公开" }] },
  ] },
  "pocket-assets": { targetLabel: "口袋孪生 ID（twinId）", inferKey: "twinId", hint: "素材由口袋上传写入，不可手改存储键或哈希。", fields: [
    { key: "label", label: "标签", type: "text" },
  ] },
  voices: { targetLabel: "明信片 ID（postcardId）", inferKey: "postcardId", hint: "音频时长/哈希由存储服务识别，不接受手填；仅可补充标签与情绪。", fields: [
    { key: "label", label: "标签", type: "text" },
    { key: "moodTag", label: "情绪标签", type: "text" },
  ] },
  "provider-documents": { targetLabel: "申请 ID（applicationId）", inferKey: "applicationId", hint: "资格原件不可覆盖，上传生成新记录并留痕。", fields: [
    { key: "type", label: "文件类型", type: "select", required: true, options: [{ value: "HEALTH_REPORT", label: "健康报告" }, { value: "EXPERIENCE_PROOF", label: "经验证明" }, { value: "OTHER", label: "其他" }] },
    { key: "issuedAt", label: "签发时间（可选）", type: "text" },
    { key: "expiresAt", label: "到期时间（可选）", type: "text" },
  ] },
  evidences: { targetLabel: "任务 ID（taskId）", inferKey: "taskId", hint: "证据补交走专用采集流程，角色限定 BEFORE/AFTER/SINGLE。", fields: [
    { key: "evidenceRole", label: "证据角色", type: "select", required: true, options: [{ value: "BEFORE", label: "服务前" }, { value: "AFTER", label: "服务后" }, { value: "SINGLE", label: "单张" }] },
  ] },
};

const UPLOAD_RESOURCES = Object.keys(UPLOAD_RULES);

function errMsg(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

function inferFromValues(values: Record<string, unknown> | undefined, key: string): string {
  const raw = values?.[key];
  return typeof raw === "string" ? raw.trim() : "";
}

export function inferUploadTarget(resource: string, values?: Record<string, unknown>): string {
  const rule = UPLOAD_RULES[resource];
  if (!rule) return "";
  return inferFromValues(values, rule.inferKey);
}

function parseField(field: ActionField, raw: string): { value: unknown; error?: string } {
  if (field.type === "number") {
    if (raw.trim() === "") return field.required ? { value: undefined, error: `${field.label}不能为空` } : { value: undefined };
    const num = Number(raw);
    if (!Number.isFinite(num)) return { value: undefined, error: `${field.label} 必须是数字` };
    return { value: num };
  }
  if (field.type === "json") {
    if (raw.trim() === "") return field.required ? { value: undefined, error: `${field.label}不能为空` } : { value: undefined };
    try { return { value: JSON.parse(raw) as unknown }; } catch { return { value: undefined, error: `${field.label} 的 JSON 格式不正确` }; }
  }
  if (field.type === "datetime-local") {
    if (!raw.trim()) return field.required ? { value: undefined, error: `${field.label}不能为空` } : { value: undefined };
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return { value: undefined, error: `${field.label} 的时间格式不正确` };
    return { value: date.toISOString() };
  }
  if (!raw.trim()) return field.required ? { value: undefined, error: `${field.label}不能为空` } : { value: undefined };
  return { value: raw };
}

export function AdminManagedOperations(props: {
  resource: string;
  recordId?: string;
  revision?: number;
  values?: Record<string, unknown>;
  onChanged?: (id?: string, resource?: string) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { resource, recordId, revision, values, onChanged, onBusyChange } = props;
  const uploadable = UPLOAD_RESOURCES.includes(resource);
  const uploadRule = UPLOAD_RULES[resource];

  const defaultTarget = useMemo(() => inferUploadTarget(resource, values), [resource, values]);
  const [targetId, setTargetId] = useState(defaultTarget);
  useEffect(() => { setTargetId(defaultTarget); }, [defaultTarget, resource]);

  const [file, setFile] = useState<File | null>(null);
  const [uploadReason, setUploadReason] = useState("");
  const [uploadData, setUploadData] = useState<Record<string, string>>({});
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadNotice, setUploadNotice] = useState("");
  const uploadKeyRef = useRef<{ sig: string; file: File; key: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [actions, setActions] = useState<ActionDescriptor[]>([]);
  const [actionsError, setActionsError] = useState("");
  const [actionsLoading, setActionsLoading] = useState(false);
  const [actionRevision, setActionRevision] = useState<number | undefined>(undefined);
  const [openKey, setOpenKey] = useState("");
  const [actionReason, setActionReason] = useState("");
  const [actionData, setActionData] = useState<Record<string, string>>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const actionKeyRef = useRef<Map<string, string>>(new Map());

  // Report the combined write-in-flight signal so the dialog can guard
  // Escape / backdrop / close while uploads or domain actions run. Keep the
  // callback in a ref so an inline parent callback does not retrigger effects.
  const onBusyChangeRef = useRef(onBusyChange);
  useEffect(() => { onBusyChangeRef.current = onBusyChange; }, [onBusyChange]);
  const busy = uploadBusy || actionBusy;
  useEffect(() => {
    onBusyChangeRef.current?.(busy);
    return () => { onBusyChangeRef.current?.(false); };
  }, [busy]);

  useEffect(() => {
    if (!recordId) { setActions([]); setActionsError(""); setOpenKey(""); setActionRevision(undefined); return; }
    const controller = new AbortController();
    setActionsLoading(true); setActionsError(""); setActions([]); setOpenKey(""); setActionRevision(undefined);
    adminRequest<{ actions: ActionDescriptor[]; expectedRevision?: number }>(`/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}/domain-action`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setActions(data.actions ?? []);
        setActionRevision(typeof data.expectedRevision === "number" ? data.expectedRevision : undefined);
      })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setActionsError(errMsg(reason, "加载业务动作失败")); })
      .finally(() => { if (!controller.signal.aborted) setActionsLoading(false); });
    return () => controller.abort();
  }, [resource, recordId, revision]);

  const stableKey = useCallback((map: Map<string, string>, sig: string): string => {
    let key = map.get(sig);
    if (!key) { key = crypto.randomUUID(); map.set(sig, key); }
    return key;
  }, []);

  function openAction(descriptor: ActionDescriptor) {
    setOpenKey(descriptor.key);
    setActionError(""); setActionNotice("");
    const seed: Record<string, string> = {};
    for (const field of descriptor.fields) {
      if (field.type === "select" && field.options?.[0]) seed[field.key] = field.options[0].value;
      else if (field.key === "reason") seed[field.key] = actionReason;
    }
    setActionData(seed);
  }

  async function submitUpload() {
    if (!uploadable || !uploadRule) return;
    if (!targetId.trim()) { setUploadError(`请填写${uploadRule.targetLabel}`); return; }
    if (!file) { setUploadError("请选择需要上传的文件"); return; }
    if (uploadReason.trim().length < 3) { setUploadError("请填写至少 3 个字的上传说明"); return; }
    setUploadBusy(true); setUploadError(""); setUploadNotice("");
    // Effective values: an unset select visually shows options[0], so the payload
    // must include that default too, otherwise required fields (e.g. type /
    // evidenceRole) are omitted and the server rejects the upload.
    const effective: Record<string, string> = {};
    for (const field of uploadRule.fields) {
      const raw = uploadData[field.key];
      effective[field.key] = raw ?? (field.type === "select" ? field.options?.[0]?.value ?? "" : "");
    }
    const payload: Record<string, unknown> = {};
    for (const field of uploadRule.fields) {
      const parsed = parseField(field, effective[field.key]);
      if (parsed.error) { setUploadError(parsed.error); setUploadBusy(false); return; }
      if (parsed.value !== undefined) payload[field.key] = parsed.value;
    }
    const sig = JSON.stringify([resource, targetId.trim(), uploadReason.trim(), payload, file.name, file.size, file.lastModified]);
    const current = uploadKeyRef.current;
    let attempt = current && current.sig === sig && current.file === file ? current : null;
    if (!attempt) {
      attempt = { sig, file, key: crypto.randomUUID() };
      uploadKeyRef.current = attempt;
    }
    const key = attempt.key;
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("reason", uploadReason.trim());
      form.set("idempotencyKey", key);
      form.set("data", JSON.stringify(payload));
      for (const field of uploadRule.fields) {
        if (effective[field.key]) form.set(field.key, effective[field.key]);
      }
      const result = await adminRequest<{ id: string }>(`/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(targetId.trim())}/upload`, { method: "POST", body: form });
      setUploadNotice(`已上传，新记录 ID：${result.id}`);
      uploadKeyRef.current = null;
      setFile(null); setUploadReason(""); setUploadData({});
      if (fileInputRef.current) fileInputRef.current.value = "";
      onChanged?.(result.id);
    } catch (reason) {
      setUploadError(errMsg(reason, "上传失败，请核对后重试"));
    } finally {
      setUploadBusy(false);
    }
  }

  async function submitAction(descriptor: ActionDescriptor) {
    if (!recordId) return;
    if (actionsLoading) { setActionError("业务动作仍在加载，请稍候再提交"); return; }
    if (actionReason.trim().length < 3) { setActionError("请填写至少 3 个字的操作原因"); return; }
    const payload: Record<string, unknown> = {};
    if (descriptor.fields.some((f) => f.key === "reason")) payload.reason = actionReason.trim();
    for (const field of descriptor.fields) {
      if (field.key === "reason") continue;
      const parsed = parseField(field, actionData[field.key] ?? "");
      if (parsed.error) { setActionError(parsed.error); return; }
      if (parsed.value !== undefined) payload[field.key] = parsed.value;
    }
    setActionBusy(true); setActionError(""); setActionNotice("");
    const expectedRevision = actionRevision ?? revision;
    const sig = JSON.stringify([resource, recordId, descriptor.key, payload, actionReason.trim(), expectedRevision]);
    const key = stableKey(actionKeyRef.current, sig);
    try {
      const result = await adminRequest<{ id: string; resource: string; message: string }>(`/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}/domain-action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: descriptor.key, data: payload, reason: actionReason.trim(), idempotencyKey: key, expectedRevision }),
      });
      setActionNotice(result.message || "操作已成功完成");
      actionKeyRef.current.delete(sig);
      onChanged?.(result.id, result.resource);
    } catch (reason) {
      setActionError(errMsg(reason, "操作失败，可使用同一幂等键重试"));
    } finally {
      setActionBusy(false);
    }
  }

  return <>
    {uploadable && uploadRule && <div className="admin-section">
      <h3>真实文件上传</h3>
      <p className="admin-muted">上传目标：{uploadRule.targetLabel}。{uploadRule.hint} 原始证据、财务与审计记录需通过业务动作更正，不会覆盖原件。</p>
      <label className="admin-field">目标 {uploadRule.targetLabel}<input value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder={defaultTarget || "请输入目标编号"} disabled={uploadBusy} /></label>
      <label className="admin-field">选择文件<input ref={fileInputRef} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} disabled={uploadBusy} /></label>
      {uploadRule.fields.map((field) => <label key={field.key} className="admin-field">{field.label}{field.type === "select"
        ? <select value={uploadData[field.key] ?? field.options?.[0]?.value ?? ""} onChange={(e) => setUploadData((p) => ({ ...p, [field.key]: e.target.value }))} disabled={uploadBusy}>{field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        : <input value={uploadData[field.key] ?? ""} onChange={(e) => setUploadData((p) => ({ ...p, [field.key]: e.target.value }))} disabled={uploadBusy} />}</label>)}
      <label className="admin-field">上传说明（必填，至少 3 字）<input value={uploadReason} onChange={(e) => setUploadReason(e.target.value)} minLength={3} disabled={uploadBusy} /></label>
      {uploadError && <p className="admin-alert error" role="alert">{uploadError}</p>}
      {uploadNotice && <p className="admin-alert" role="status">{uploadNotice}</p>}
      <div className="admin-actions"><button type="button" className="admin-button primary" disabled={uploadBusy} onClick={() => void submitUpload()}>{uploadBusy ? "正在上传…" : "上传文件"}</button></div>
    </div>}

    {recordId && <div className="admin-section">
      <h3>业务操作</h3>
      <p className="admin-muted">操作对象：当前记录 {recordId}。原证据/财务/审计记录保留，只能通过如下业务动作更正，不要直接猜测操作方式。</p>
      {actionsLoading && <p className="admin-empty" role="status">正在加载业务动作…</p>}
      {actionsError && <p className="admin-alert error" role="alert">{actionsError}</p>}
      {!actionsLoading && !actionsError && actions.length === 0 && <p className="admin-muted">该记录暂无可用业务动作，请通过对应领域入口处理。</p>}
      {actions.map((descriptor) => {
        const open = openKey === descriptor.key;
        return <div key={descriptor.key} className="admin-section" style={{ paddingTop: 0 }}>
          <div className="admin-actions" style={{ paddingTop: 8 }}>
            {descriptor.href
              ? <Link className="admin-button" href={descriptor.href}>{descriptor.label}</Link>
              : <button type="button" className="admin-button" disabled={actionBusy} onClick={() => openAction(descriptor)}>{open ? "收起：" : "展开："}{descriptor.label}</button>}
          </div>
          <p className="admin-muted">{descriptor.description}</p>
          {open && !descriptor.href && <div>
            <dl className="admin-kv"><dt>操作对象</dt><dd>当前记录 {recordId}</dd><dt>操作动作</dt><dd>{descriptor.key}</dd></dl>
            {descriptor.fields.filter((f) => f.key !== "reason").map((field) => <label key={field.key} className="admin-field">{field.label}{field.type === "select"
              ? <select value={actionData[field.key] ?? field.options?.[0]?.value ?? ""} onChange={(e) => setActionData((p) => ({ ...p, [field.key]: e.target.value }))} disabled={actionBusy}>{field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : field.type === "textarea" || field.type === "json"
                ? <textarea value={actionData[field.key] ?? ""} onChange={(e) => setActionData((p) => ({ ...p, [field.key]: e.target.value }))} disabled={actionBusy} spellCheck={field.type === "json" ? false : undefined} />
                : <input type={field.type === "number" ? "number" : field.type === "datetime-local" ? "datetime-local" : "text"} step={field.type === "number" ? "any" : undefined} value={actionData[field.key] ?? ""} onChange={(e) => setActionData((p) => ({ ...p, [field.key]: e.target.value }))} disabled={actionBusy} />}</label>)}
            <label className="admin-field">操作原因（必填，至少 3 字）<input value={actionReason} onChange={(e) => setActionReason(e.target.value)} minLength={3} disabled={actionBusy} /></label>
            {actionError && <p className="admin-alert error" role="alert">{actionError}</p>}
            {actionNotice && <p className="admin-alert" role="status">{actionNotice}</p>}
            <div className="admin-actions"><button type="button" className="admin-button primary" disabled={actionBusy || actionsLoading} onClick={() => void submitAction(descriptor)}>{actionBusy ? "正在执行…" : actionsLoading ? "加载中…" : "执行操作"}</button></div>
          </div>}
        </div>;
      })}
      {!recordId && <p className="admin-muted">选择记录后可使用业务操作。</p>}
      <p className="admin-muted">当前记录版本 {revision ?? "—"} · 生成于 {displayDate(null)}</p>
    </div>}
  </>;
}
