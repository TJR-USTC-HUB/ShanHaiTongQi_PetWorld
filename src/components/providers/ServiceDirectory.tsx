"use client";

import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Card, EmptyState, ErrorState, Input, LoadingState, StatusCard } from "@/components/ui";

type Provider = { id: string; type: "individual" | "business"; serviceTypes: string[]; species: string[]; districts: string[]; priceText: string; bio: string; businessName: string | null; isExample: boolean; hasBookingAccount: boolean };
type Candidate = { providerId: string; distanceM: number; demo: boolean; providerName: string | null; providerType: string; priceText: string; quoteCents: number; tierMaxDistanceM: number };
const serviceLabels: Record<string, string> = { home_feeding: "上门喂养", boarding: "寄养托管" };

export function ServiceDirectory() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const orderId = searchParams.get("orderId");
  const [serviceType, setServiceType] = useState(""); const [district, setDistrict] = useState(""); const [species, setSpecies] = useState(""); const [type, setType] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [candidates, setCandidates] = useState<Candidate[]>([]); const [candidateStatus, setCandidateStatus] = useState<"loading" | "ready" | "empty" | "error">("loading"); const [candidateError, setCandidateError] = useState(""); const [selectedProviderId, setSelectedProviderId] = useState(""); const [selecting, setSelecting] = useState(false);
  const [queryKey, setQueryKey] = useState(0);
  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    setCandidateStatus("loading"); setCandidateError("");
    fetch(`/api/orders/${encodeURIComponent(orderId)}/candidates`, { cache: "no-store" }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "候选服务方加载失败");
      if (!cancelled) { const items = body.data.candidates as Candidate[]; setCandidates(items); setCandidateStatus(items.length ? "ready" : "empty"); }
    }).catch((reason: unknown) => { if (!cancelled) { setCandidateError(reason instanceof Error ? reason.message : "候选服务方加载失败"); setCandidateStatus("error"); } });
    return () => { cancelled = true; };
  }, [orderId]);
  async function selectCandidate() {
    if (!orderId || !selectedProviderId || selecting) return;
    setSelecting(true); setCandidateError("");
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/select-provider`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: selectedProviderId }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "服务方选择没有保存");
      router.push(`/orders/${encodeURIComponent(orderId)}`);
    } catch (reason) { setCandidateError(reason instanceof Error ? reason.message : "服务方选择没有保存"); }
    finally { setSelecting(false); }
  }
  useEffect(() => { let cancelled = false; setStatus("loading"); const params = new URLSearchParams(); if (serviceType) params.set("serviceType", serviceType); if (district) params.set("district", district); if (species) params.set("species", species); if (type) params.set("type", type); fetch(`/api/providers?${params.toString()}`).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "目录加载失败"); if (!cancelled) { const items = body.data.providers as Provider[]; setProviders(items); setStatus(items.length ? "ready" : "empty"); } }).catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [queryKey, district, serviceType, species, type]);
  return <div className="stack">{orderId && <Card><div className="section-heading"><h2>匹配宠托师</h2><span className="tag tag-soft">订单 {orderId.slice(-8)}</span></div><p className="muted">候选服务方按服务类型、区域、物种和服务半径由后端筛选，报价由距离阶梯计算。</p>{candidateStatus === "loading" && <LoadingState title="正在匹配符合条件的服务方" />}{candidateStatus === "error" && <StatusCard type="error" title="候选服务方加载失败" description={candidateError} />}{candidateStatus === "empty" && <EmptyState title="暂时没有符合条件的服务方" description="可以稍后再试，或返回对话调整服务地点和时间。" />}{candidateStatus === "ready" && <div className="form-stack" style={{ marginTop: 12 }}><label className="form-label">选择服务方<select aria-label="候选服务方" className="ui-input" value={selectedProviderId} onChange={(event) => setSelectedProviderId(event.target.value)}><option value="">请选择</option>{candidates.map((candidate) => <option key={candidate.providerId} value={candidate.providerId}>{candidate.providerName ?? "个人照护者"} · ¥{(candidate.quoteCents / 100).toFixed(2)} · {candidate.distanceM} 米</option>)}</select></label><div className="stack">{candidates.map((candidate) => <div className="action-card" key={candidate.providerId}><strong>{candidate.providerName ?? "个人照护者"}</strong><span>{candidate.providerType === "business" ? "专业商家" : "个人照护者"} · {candidate.distanceM} 米 · ¥{(candidate.quoteCents / 100).toFixed(2)}</span><span>{candidate.priceText}{candidate.demo ? " · 示例" : ""}</span></div>)}</div><Button onClick={() => void selectCandidate()} disabled={!selectedProviderId || selecting}>{selecting ? "正在提交" : "选择并发布服务"}</Button></div>}{candidateError && candidateStatus !== "error" && <StatusCard type="error" title="操作没有完成" description={candidateError} />}</Card>}{!orderId && <><Card><form className="form-stack" onSubmit={(event) => { event.preventDefault(); setQueryKey((key) => key + 1); }}><label className="form-label">服务类型<select className="ui-input" value={serviceType} onChange={(event) => setServiceType(event.target.value)}><option value="">全部类型</option><option value="home_feeding">上门喂养</option><option value="boarding">寄养托管</option></select></label><label className="form-label">服务区域<Input value={district} onChange={(event) => setDistrict(event.target.value)} placeholder="例如：海淀区" /></label><label className="form-label">适用宠物<Input value={species} onChange={(event) => setSpecies(event.target.value)} placeholder="例如：猫" /></label><label className="form-label">服务方类型<select className="ui-input" value={type} onChange={(event) => setType(event.target.value)}><option value="">个人和商家</option><option value="individual">个人照护者</option><option value="business">专业商家</option></select></label><Button type="submit">筛选服务方</Button></form></Card><Link className="text-link" href="/sitter/me">成为照护者</Link>{status === "loading" && <LoadingState title="正在加载服务目录" />}{status === "error" && <ErrorState title="服务目录暂时打不开" />}{status === "empty" && <EmptyState title="暂时没有符合条件的服务方" description="可以调整服务类型、区域或适用宠物后再试。" />}{status === "ready" && <div className="stack">{providers.map((provider) => <Link key={provider.id} href={`/assistant?providerId=${encodeURIComponent(provider.id)}`}><Card><div className="section-heading"><h2>{provider.businessName ?? "个人照护者"}</h2><span className="tag tag-soft">{provider.type === "business" ? "专业商家" : "个人照护者"}</span></div><p className="muted">{provider.isExample ? "示例资料" : "资料人工审核"} · {provider.serviceTypes.map((item) => serviceLabels[item] ?? item).join("、")}</p><p className="muted">{provider.districts.join("、")} · {provider.species.join("、")}</p><p>{provider.priceText}</p>{provider.type === "business" && !provider.hasBookingAccount && <p className="muted">该商家暂未开通在线接单（示例资料）</p>}</Card></Link>)}</div>}</>}</div>;
}
