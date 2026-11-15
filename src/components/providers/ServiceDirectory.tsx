"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Card, EmptyState, LoadingState, StatusCard } from "@/components/ui";

type Candidate = { providerId: string; distanceM: number; demo: boolean; providerName: string | null; providerType: string; priceText: string; quoteCents: number; tierMaxDistanceM: number };

function idempotencyKey(orderId: string, providerId: string) { return `select-provider:${orderId}:${providerId}`; }
function distanceTier(maxDistanceM: number) { return maxDistanceM >= 1000 ? `${(maxDistanceM / 1000).toFixed(1).replace(/\.0$/, "")} 公里内` : `${maxDistanceM} 米内`; }

export function ServiceDirectory({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [error, setError] = useState("");
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selecting, setSelecting] = useState(false);

  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    setStatus("loading"); setError("");
    fetch(`/api/orders/${encodeURIComponent(orderId)}/candidates`, { cache: "no-store" }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "候选服务方加载失败");
      if (!cancelled) {
        const items = body.data.candidates as Candidate[];
        setCandidates(items); setSelectedProviderId(items[0]?.providerId ?? ""); setStatus(items.length ? "ready" : "empty");
      }
    }).catch((reason: unknown) => { if (!cancelled) { setError(reason instanceof Error ? reason.message : "候选服务方加载失败"); setStatus("error"); } });
    return () => { cancelled = true; };
  }, [orderId]);

  async function selectCandidate() {
    if (!orderId || !selectedProviderId || selecting) return;
    const key = idempotencyKey(orderId, selectedProviderId);
    setSelecting(true); setError("");
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/select-provider`, { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify({ providerId: selectedProviderId, idempotencyKey: key }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "服务方选择没有保存");
      router.push(`/orders/${encodeURIComponent(orderId)}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "服务方选择没有保存"); }
    finally { setSelecting(false); }
  }

  return <div className="stack" data-testid="service-directory">
    <Card><div className="section-heading"><h2>选择宠托师</h2><span className="tag tag-soft">订单 {orderId.slice(-8)}</span></div><p className="muted">候选人已按服务范围和距离筛选，报价来自服务距离档位。选择后会等待宠托师确认。</p>
      {status === "loading" && <LoadingState title="正在匹配符合条件的宠托师" />}
      {status === "error" && <StatusCard type="error" title="候选服务方加载失败" description={error} action={<button className="ui-button ui-button-secondary" onClick={() => window.location.reload()}>重试</button>} />}
      {status === "empty" && <EmptyState title="暂时没有符合条件的宠托师" description="可以回到对话调整服务地点和时间。" />}
      {status === "ready" && <div className="form-stack" style={{ marginTop: 12 }}>
        <div className="provider-candidate-list">{candidates.map((candidate) => <label className={`provider-candidate${selectedProviderId === candidate.providerId ? " selected" : ""}`} key={candidate.providerId}><input type="radio" name="provider" value={candidate.providerId} checked={selectedProviderId === candidate.providerId} onChange={() => setSelectedProviderId(candidate.providerId)} /><span className="provider-candidate-copy"><strong>{candidate.providerName ?? "个人宠托师"}</strong><span>{candidate.providerType === "business" ? "专业商家" : "个人宠托师"}{candidate.demo ? " · 示例资料" : ""}</span><span>{candidate.distanceM >= 1000 ? `${(candidate.distanceM / 1000).toFixed(1)} 公里` : `${candidate.distanceM} 米`} · {distanceTier(candidate.tierMaxDistanceM)}</span><span>{candidate.priceText} · ¥{(candidate.quoteCents / 100).toFixed(2)}</span></span></label>)}</div>
        <Button onClick={() => void selectCandidate()} disabled={!selectedProviderId || selecting}>{selecting ? "正在提交选择" : "选择并等待确认"}</Button>
      </div>}
      {error && status !== "error" && <StatusCard type="error" title="操作没有完成" description={error} />}
    </Card>
  </div>;
}

/** Embedded selector used by the owner contract review without navigating away. */
export function CandidateSelector({ orderId, onSelected, onSelectingChange }: { orderId: string; onSelected: () => Promise<void> | void; onSelectingChange?: (selecting: boolean) => void }) {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [error, setError] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setStatus("loading"); setError("");
    fetch(`/api/orders/${encodeURIComponent(orderId)}/candidates`, { cache: "no-store" }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "候选服务方加载失败");
      if (!cancelled) { const items = body.data.candidates as Candidate[]; setCandidates(items); setStatus(items.length ? "ready" : "empty"); }
    }).catch((reason: unknown) => { if (!cancelled) { setError(reason instanceof Error ? reason.message : "候选服务方加载失败"); setStatus("error"); } });
    return () => { cancelled = true; };
  }, [orderId, reload]);
  const selectCandidate = async () => {
    if (!selectedProviderId || selecting) return;
    const key = idempotencyKey(orderId, selectedProviderId);
    setSelecting(true); onSelectingChange?.(true); setError("");
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/select-provider`, { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify({ providerId: selectedProviderId, idempotencyKey: key }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "服务方选择没有保存");
      await onSelected();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "服务方选择没有保存"); }
    finally { setSelecting(false); onSelectingChange?.(false); }
  };
  return <div className="form-stack"><h3>匹配宠托师</h3><p className="muted">候选服务方由后端筛选和报价；选择后仍需主人确认方案。</p>
    {status === "loading" && <LoadingState title="正在匹配符合条件的服务方" />}
    {status === "error" && <StatusCard type="error" title="候选服务方加载失败" description={error} />}
    {status === "empty" && <EmptyState title="暂时没有符合条件的服务方" description="可以稍后重试，或调整服务地点和时间。" />}
    {(status === "error" || status === "empty") && <Button variant="secondary" onClick={() => setReload((value) => value + 1)}>重试匹配</Button>}
    {status === "ready" && <><div className="provider-candidate-list">{candidates.map((candidate) => <label className={`provider-candidate${selectedProviderId === candidate.providerId ? " selected" : ""}`} key={candidate.providerId}><input type="radio" name="inline-provider" value={candidate.providerId} checked={selectedProviderId === candidate.providerId} onChange={() => setSelectedProviderId(candidate.providerId)} /><span className="provider-candidate-copy"><strong>{candidate.providerName ?? "个人宠托师"}</strong><span>{candidate.providerType === "business" ? "专业商家" : "个人宠托师"}{candidate.demo ? " · 示例资料" : ""}</span><span>{candidate.distanceM >= 1000 ? `${(candidate.distanceM / 1000).toFixed(1)} 公里` : `${candidate.distanceM} 米`} · {distanceTier(candidate.tierMaxDistanceM)}</span><span>{candidate.priceText} · ¥{(candidate.quoteCents / 100).toFixed(2)}</span></span></label>)}</div><Button onClick={() => void selectCandidate()} disabled={!selectedProviderId || selecting}>{selecting ? "正在提交选择" : "选择此服务方"}</Button></>}
    {error && status === "ready" && <StatusCard type="error" title="操作没有完成" description={error} />}
  </div>;
}
