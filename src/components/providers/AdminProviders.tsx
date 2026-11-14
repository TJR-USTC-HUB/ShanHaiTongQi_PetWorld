"use client";

import { useEffect, useState } from "react";
import { Button, Card, EmptyState, ErrorState, LoadingState, StatusCard } from "@/components/ui";

type Provider = { id: string; type: string; businessName: string | null; status: string; isListed: boolean; isExample: boolean; userId: string | null };
type Application = { id: string; applicantId: string; profileId: string | null; status: string; reviewReason: string | null; createdAt: string };
const reviewLabels: Record<string, string> = { pending: "资料人工审核 · 待处理", approved: "资料人工审核 · 已通过", rejected: "资料人工审核 · 未通过", suspended: "资料人工审核 · 暂停" };

export function AdminProviders() {
  const [providers, setProviders] = useState<Provider[]>([]); const [applications, setApplications] = useState<Application[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading"); const [message, setMessage] = useState("");
  async function load() { setStatus("loading"); try { const response = await fetch("/api/admin/providers"); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "管理列表加载失败"); setProviders(body.data.providers); setApplications(body.data.applications); setStatus(body.data.providers.length || body.data.applications.length ? "ready" : "empty"); } catch (reason) { setMessage(reason instanceof Error ? reason.message : "管理列表加载失败"); setStatus("error"); } }
  useEffect(() => { void load(); }, []);
  async function review(id: string, reviewStatus: "approved" | "rejected") { const reviewReason = reviewStatus === "rejected" ? window.prompt("请填写资料人工审核未通过的原因") ?? "" : "资料人工审核通过"; const response = await fetch(`/api/admin/provider-applications/${id}/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: reviewStatus, reviewReason }) }); const body = await response.json(); if (!response.ok) { setMessage(body.error?.message ?? "审核失败"); return; } await load(); }
  async function toggle(provider: Provider) { const response = await fetch(`/api/admin/providers/${provider.id}/listed`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ isListed: !provider.isListed }) }); const body = await response.json(); if (!response.ok) { setMessage(body.error?.message ?? "上下架失败"); return; } await load(); }
  if (status === "loading") return <LoadingState title="正在加载管理列表" />;
  if (status === "error") return <ErrorState title={message || "管理列表暂时打不开"} />;
  if (status === "empty") return <EmptyState title="还没有服务方资料" description="个人照护者提交申请后会出现在这里。" />;
  return <div className="stack">{message && <StatusCard type="error" title="操作没有完成" description={message} />}<Card><h2>待审核资料</h2>{applications.filter((item) => item.status === "pending").length ? <div className="stack" style={{ marginTop: 12 }}>{applications.filter((item) => item.status === "pending").map((application) => <div key={application.id}><p className="muted">申请人：{application.applicantId}</p><Button variant="trust" onClick={() => review(application.id, "approved")}>通过</Button> <Button variant="secondary" onClick={() => review(application.id, "rejected")}>拒绝</Button></div>)}</div> : <p className="muted">暂无待审核资料。</p>}</Card><Card><h2>服务方上下架</h2><div className="stack" style={{ marginTop: 12 }}>{providers.map((provider) => <div key={provider.id}><div className="section-heading"><strong>{provider.businessName ?? "个人照护者"}</strong><span className="tag tag-soft">{reviewLabels[provider.status] ?? "资料人工审核"} · {provider.isExample ? "示例" : "申请"}</span></div><p className="muted">{provider.userId ? "有绑定操作账号" : "无绑定操作账号"}</p><Button variant="secondary" onClick={() => toggle(provider)}>{provider.isListed ? "下架" : "上架"}</Button></div>)}</div></Card></div>;
}
