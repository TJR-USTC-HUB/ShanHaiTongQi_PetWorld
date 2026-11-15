"use client";

import { serviceDistricts } from "@/lib/contracts/service-address";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CandidateSelector } from "@/components/providers/ServiceDirectory";
import { Button, Card, StatusCard } from "@/components/ui";

type Details = { serviceType?: "PET_HOME_VISIT" | "CAT_HOME_VISIT"; vaccinationStatus?: string; waterType?: string; suppliesLocation?: string; emergencyPlan?: string; cancellationTerms?: string; foodBrand?: string; feedingAmountG?: number; preferredStart?: string; preferredEnd?: string; durationMinutes?: number; district?: string; budgetCents?: number };
type PlanTask = { code: string; title: string; instruction?: string; evidenceRequirements?: string[]; requiredEvidence?: string[]; verificationQuestions?: Array<{ id: string; prompt: string; options?: string[] }> };
export type ContractReviewData = {
  details: Details; budgetCents: number | null; quoteCents: number | null; providerId: string | null;
  current: { contractId: string; contractHash: string; version: number; status: string; plan?: { tasks: PlanTask[]; specialRequirements?: Array<{ id?: string; text?: string }>; prohibitions?: Array<{ id?: string; text?: string }>; serviceWindow?: { start?: string; end?: string }; durationMinutes?: number } } | null;
  conflicts?: Array<{ code: string; question: string; resolved: boolean }>;
  resolutionEventIds?: string[];
  ownerConfirmed: boolean; providerConfirmed: boolean; canOwnerConfirm: boolean; canProviderConfirm: boolean; blockingReasons: string[]; cancellationProposal: string | null;
};
const fields = [
  ["vaccinationStatus", "疫苗情况"], ["waterType", "饮水类型"], ["suppliesLocation", "用品位置"],
  ["emergencyPlan", "应急方案"], ["cancellationTerms", "取消条款提案"], ["foodBrand", "食物品牌（可选）"],
] as const;
const evidenceLabels: Record<string, string> = { LOCATION_EVENT: "位置记录", IN_APP_IMAGE: "现场照片", FEED_AMOUNT_TEXT: "喂食量文字", BEFORE_IMAGE: "服务前照片", AFTER_IMAGE: "服务后照片", OBSERVATION_TEXT: "观察记录", CHECKOUT_EVENT: "签退记录", FINAL_CHECKLIST: "终检清单", BEFORE: "服务前照片", AFTER: "服务后照片", SINGLE: "现场照片" };
function money(cents: number | null) { return cents === null ? "待确定" : `¥${(cents / 100).toFixed(2)}`; }

export function ContractReview({ id, status, role, review, refresh }: { id: string; status: string; role: "owner" | "provider"; review: ContractReviewData; refresh: () => Promise<void> }) {
  const [details, setDetails] = useState<Details>(review.details ?? {});
  const [amount, setAmount] = useState(review.details?.feedingAmountG?.toString() ?? "");
  const [budget, setBudget] = useState(review.details?.budgetCents === undefined ? "" : (review.details.budgetCents / 100).toFixed(2));
  const [duration, setDuration] = useState(review.details?.durationMinutes?.toString() ?? "");
  const [acceptQuote, setAcceptQuote] = useState<string | null>(null);
  const [acceptTerms, setAcceptTerms] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showCandidates, setShowCandidates] = useState(false);
  const [selectingCandidate, setSelectingCandidate] = useState(false);
  const current = review.current;
  const proposalKey = JSON.stringify([current?.contractId, current?.contractHash, review.quoteCents, review.cancellationProposal]);
  const detailsSnapshot = JSON.stringify(review.details ?? {});
  const appliedDetails = useRef(detailsSnapshot);
  const dirtyFields = useRef(new Set<keyof Details>());
  useLayoutEffect(() => {
    setAcceptQuote(null); setAcceptTerms(null);
  }, [current?.contractId, current?.contractHash, review.quoteCents, review.cancellationProposal]);
  useEffect(() => {
    if (busy || appliedDetails.current === detailsSnapshot) return;
    appliedDetails.current = detailsSnapshot;
    const updated = JSON.parse(detailsSnapshot) as Details;
    setDetails((previous) => {
      const merged = { ...updated };
      for (const key of dirtyFields.current) {
        if (key in previous) Object.assign(merged, { [key]: previous[key] });
        else delete merged[key];
      }
      return merged;
    });
    if (!dirtyFields.current.has("feedingAmountG")) setAmount(updated.feedingAmountG?.toString() ?? "");
    if (!dirtyFields.current.has("durationMinutes")) setDuration(updated.durationMinutes?.toString() ?? "");
    if (!dirtyFields.current.has("budgetCents")) setBudget(updated.budgetCents === undefined ? "" : (updated.budgetCents / 100).toFixed(2));
  }, [detailsSnapshot, busy]);
  async function submit(path: string, payload: unknown) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "操作没有完成");
      setAcceptQuote(null); setAcceptTerms(null);
      if (path.endsWith("/contract") && typeof payload === "object" && payload !== null && "action" in payload && payload.action === "update_details") dirtyFields.current.clear();
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "操作没有完成"); }
    finally { setBusy(false); }
  }
  const confirmation = () => {
    if (!current || review.quoteCents === null) return;
    const payload = { contractId: current.contractId, contractHash: current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true };
    void submit(`/api/orders/${encodeURIComponent(id)}/${role === "owner" ? "contract" : "provider-accept"}`, role === "owner" ? { action: "approve", ...payload } : payload);
  };
  const canConfirm = role === "owner" ? review.canOwnerConfirm : review.canProviderConfirm;
  return <div className="stack">
    {role === "owner" && !review.providerConfirmed && ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(status) && <Card><h2>补充本次照护资料</h2><p className="muted">请填写本次真实情况，保存后生成新的待确认方案。</p><form className="form-stack" onSubmit={(event) => { event.preventDefault(); const next = { ...Object.fromEntries(Object.entries(details).filter(([, value]) => typeof value === "string" && value.trim())), ...(amount ? { feedingAmountG: Number(amount) } : {}), ...(duration ? { durationMinutes: Number(duration) } : {}), ...(budget ? { budgetCents: Math.round(Number(budget) * 100) } : {}) }; void submit(`/api/orders/${encodeURIComponent(id)}/contract`, { action: "update_details", details: next }); }}>
      <fieldset disabled={busy || selectingCandidate} className="form-stack" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      {fields.map(([key, label]) => <label className="form-label" key={key}>{label}<textarea aria-label={label} className="ui-input" rows={2} value={details[key] ?? ""} onChange={(event) => { dirtyFields.current.add(key); setDetails((old) => ({ ...old, [key]: event.target.value })); }} /></label>)}
      <label className="form-label">每次喂食量（克，可选）<input aria-label="每次喂食量（克，可选）" className="ui-input" type="number" min="0.01" step="any" value={amount} onChange={(event) => { dirtyFields.current.add("feedingAmountG"); setAmount(event.target.value); }} /></label>
      <p className="muted">已有的服务类型、时间、区域和预算会沿用；需要补充或修改时填写以下项目。</p>
      <label className="form-label">服务类型<select aria-label="服务类型" className="ui-input" value={details.serviceType ?? ""} onChange={(event) => { dirtyFields.current.add("serviceType"); setDetails((old) => ({ ...old, serviceType: event.target.value === "PET_HOME_VISIT" || event.target.value === "CAT_HOME_VISIT" ? event.target.value : undefined })); }}><option value="">请选择服务类型</option><option value="PET_HOME_VISIT">宠物上门基础照护</option><option value="CAT_HOME_VISIT">猫咪上门基础照护</option></select></label>
      <label className="form-label">服务开始时间<input aria-label="服务开始时间" className="ui-input" type="datetime-local" value={details.preferredStart ? new Date(new Date(details.preferredStart).getTime() - new Date(details.preferredStart).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ""} onChange={(event) => { dirtyFields.current.add("preferredStart"); setDetails((old) => ({ ...old, preferredStart: event.target.value ? new Date(event.target.value).toISOString() : undefined })); }} /></label>
      <label className="form-label">服务结束时间<input aria-label="服务结束时间" className="ui-input" type="datetime-local" value={details.preferredEnd ? new Date(new Date(details.preferredEnd).getTime() - new Date(details.preferredEnd).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ""} onChange={(event) => { dirtyFields.current.add("preferredEnd"); setDetails((old) => ({ ...old, preferredEnd: event.target.value ? new Date(event.target.value).toISOString() : undefined })); }} /></label>
      <label className="form-label">服务时长（分钟）<input aria-label="服务时长（分钟）" className="ui-input" type="number" min="1" step="1" value={duration} onChange={(event) => { dirtyFields.current.add("durationMinutes"); setDuration(event.target.value); }} /></label>
      <label className="form-label">服务区域<select aria-label="服务区域" className="ui-input" value={details.district ?? ""} onChange={(event) => { dirtyFields.current.add("district"); setDetails((old) => ({ ...old, district: event.target.value || undefined })); }}><option value="">沿用已有区域</option>{serviceDistricts.map((district) => <option key={district} value={district}>{district}</option>)}</select></label>
      <label className="form-label">预算（元）<input aria-label="预算（元）" className="ui-input" type="number" min="0" step="0.01" value={budget} onChange={(event) => { dirtyFields.current.add("budgetCents"); setBudget(event.target.value); }} /></label>
      <Button type="submit" disabled={busy}>保存资料并生成方案</Button>
      </fieldset>
    </form></Card>}
    <Card><h2>报价与双方确认</h2><p>主人预算：{money(review.budgetCents)}</p><p>服务方报价：{money(review.quoteCents)}</p><p>取消条款提案：{review.cancellationProposal ?? "待填写"}</p><p className="muted">{current ? `方案 v${current.version} · ${review.providerConfirmed ? "双方已确认，方案已生效" : review.ownerConfirmed ? "主人已确认，等待服务方确认，方案尚未生效" : "草案，尚未生效"}` : "尚未生成方案"}</p>
      {role === "owner" && !review.providerConfirmed && !busy && !selectingCandidate && ["PLAN_REVIEW", "PROVIDER_PENDING"].includes(status) && <Button variant="secondary" onClick={() => setShowCandidates((visible) => !visible)}>{showCandidates ? "收起候选服务方" : review.providerId ? "更换候选服务方" : "选择候选服务方"}</Button>}{showCandidates && !busy && role === "owner" && !review.providerConfirmed && <CandidateSelector orderId={id} onSelectingChange={setSelectingCandidate} onSelected={async () => { await refresh(); setShowCandidates(false); }} />}
      {review.blockingReasons?.map((reason, index) => <p key={index}>待补充：{reason}</p>)}
      {current?.plan && <div className="stack"><h3>{review.providerConfirmed ? "已生效的照护方案" : "待确认的照护方案"}</h3>{current.plan.serviceWindow && <p>服务时间：{current.plan.serviceWindow.start ?? "待定"} 至 {current.plan.serviceWindow.end ?? "待定"}</p>}{current.plan.durationMinutes && <p>服务时长：{current.plan.durationMinutes} 分钟</p>}{current.plan.tasks.map((task) => <div className="action-card" key={task.code}><strong>{task.title}</strong><span>{task.instruction}</span>{(task.evidenceRequirements ?? task.requiredEvidence ?? []).length > 0 && <span>必需证据：{(task.evidenceRequirements ?? task.requiredEvidence ?? []).map((item) => evidenceLabels[item] ?? item).join("、")}</span>}{task.verificationQuestions?.map((question) => <span key={question.id}>核验问题：{question.prompt}{question.options?.length ? `（${question.options.join("、")}）` : ""}</span>)}</div>)}{current.plan.specialRequirements?.map((item, index) => item.text && <p key={item.id ?? index}>特殊要求：{item.text}</p>)}{current.plan.prohibitions?.map((item, index) => item.text && <p key={item.id ?? index}>禁忌：{item.text}</p>)}</div>}
      {current && !review.providerConfirmed && (role === "owner" ? !review.ownerConfirmed : review.ownerConfirmed) && <div className="form-stack"><label><input type="checkbox" checked={acceptQuote === proposalKey} onChange={(event) => setAcceptQuote(event.target.checked ? proposalKey : null)} /> 我确认上述报价</label><label><input type="checkbox" checked={acceptTerms === proposalKey} onChange={(event) => setAcceptTerms(event.target.checked ? proposalKey : null)} /> 我同意上述取消条款</label><Button onClick={confirmation} disabled={busy || selectingCandidate || !canConfirm || acceptQuote !== proposalKey || acceptTerms !== proposalKey || review.quoteCents === null || !review.cancellationProposal}>{role === "owner" ? "确认报价与照护方案" : "确认条款并接单"}</Button></div>}
    </Card>{error && <StatusCard type="error" title="操作没有完成" description={error} />}
  </div>;
}
