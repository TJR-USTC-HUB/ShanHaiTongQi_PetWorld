"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, EmptyState, LoadingState, StatusCard } from "@/components/ui";

type Provider = { id: string; type: string; businessName: string | null; status: string; isListed: boolean; isExample: boolean; userId: string | null };
type Application = { id: string; applicantId: string; profileId: string | null; status: string; reviewReason: string | null; createdAt: string };
type Notice = { type: "error" | "success"; title: string };
const reviewLabels: Record<string, string> = { pending: "资料人工审核 · 待处理", approved: "资料人工审核 · 已通过", rejected: "资料人工审核 · 未通过", suspended: "资料人工审核 · 暂停" };

export function AdminProviders() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const actionPending = useRef(false);

  const load = useCallback(async (initial = false) => {
    if (initial) setStatus("loading");
    setLoadError("");
    try {
      const response = await fetch("/api/admin/providers", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "管理列表加载失败");
      if (!Array.isArray(body.data?.providers) || !Array.isArray(body.data?.applications)) throw new Error("管理列表暂时不可用，请重试");
      setProviders(body.data.providers); setApplications(body.data.applications);
      setStatus(body.data.providers.length || body.data.applications.length ? "ready" : "empty");
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : "管理列表加载失败");
      if (initial) setStatus("error");
    }
  }, []);
  useEffect(() => { void load(true); }, [load]);

  const review = async (id: string, reviewStatus: "approved" | "rejected") => {
    if (actionPending.current) return;
    const reviewReason = reviewStatus === "rejected" ? window.prompt("请填写资料人工审核未通过的原因") : "资料人工审核通过";
    if (reviewReason === null) return;
    if (reviewStatus === "rejected" && !reviewReason.trim()) { setNotice({ type: "error", title: "请填写资料人工审核未通过的原因" }); return; }
    actionPending.current = true; setBusy(`review:${id}`); setNotice(null);
    try {
      const response = await fetch(`/api/admin/provider-applications/${encodeURIComponent(id)}/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: reviewStatus, reviewReason }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "审核失败，请重试");
      if (body.data?.application?.status !== reviewStatus) throw new Error("审核结果暂未确认，请刷新管理列表");
      setApplications((current) => current.map((application) => application.id === id ? { ...application, status: reviewStatus, reviewReason } : application));
      setNotice({ type: "success", title: reviewStatus === "approved" ? "资料人工审核已通过" : "资料人工审核未通过，原因已保存" });
      await load();
    } catch (reason) { setNotice({ type: "error", title: reason instanceof Error ? reason.message : "审核失败，请重试" }); }
    finally { actionPending.current = false; setBusy(null); }
  };

  const toggle = async (provider: Provider) => {
    if (actionPending.current) return;
    actionPending.current = true; setBusy(`toggle:${provider.id}`); setNotice(null);
    try {
      const isListed = !provider.isListed;
      const response = await fetch(`/api/admin/providers/${encodeURIComponent(provider.id)}/listed`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ isListed }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "上下架失败，请重试");
      if (body.data?.provider?.isListed !== isListed) throw new Error("上下架结果暂未确认，请刷新管理列表");
      setProviders((current) => current.map((item) => item.id === provider.id ? { ...item, isListed } : item));
      setNotice({ type: "success", title: isListed ? "服务方已上架" : "服务方已下架" });
      await load();
    } catch (reason) { setNotice({ type: "error", title: reason instanceof Error ? reason.message : "上下架失败，请重试" }); }
    finally { actionPending.current = false; setBusy(null); }
  };

  if (status === "loading") return <LoadingState title="正在加载管理列表" />;
  if (status === "error") return <StatusCard type="error" title="管理列表暂时打不开" description={loadError} action={<Button variant="secondary" onClick={() => void load(true)}>重试管理列表</Button>} />;
  if (status === "empty") return <EmptyState title="还没有服务方资料" description="个人照护者提交申请后会出现在这里。" />;
  return <div className="stack" aria-busy={Boolean(busy)}>
    {notice && <StatusCard type={notice.type} title={notice.title} />}
    {loadError && <StatusCard type="error" title="管理列表刷新失败" description={loadError} action={<Button variant="secondary" disabled={Boolean(busy)} onClick={() => void load()}>重试刷新列表</Button>} />}
    <Card><h2>待审核资料</h2>{applications.filter((item) => item.status === "pending").length ? <div className="stack" style={{ marginTop: 12 }}>{applications.filter((item) => item.status === "pending").map((application) => <div key={application.id}><p className="muted">申请人：{application.applicantId}</p><Button variant="trust" disabled={Boolean(busy)} onClick={() => void review(application.id, "approved")}>{busy === `review:${application.id}` ? "正在审核" : "通过"}</Button> <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void review(application.id, "rejected")}>拒绝</Button></div>)}</div> : <p className="muted">暂无待审核资料。</p>}</Card>
    <Card><h2>服务方上下架</h2><div className="stack" style={{ marginTop: 12 }}>{providers.map((provider) => <div key={provider.id}><div className="section-heading"><strong>{provider.businessName ?? "个人照护者"}</strong><span className="tag tag-soft">{reviewLabels[provider.status] ?? "资料人工审核"} · {provider.isExample ? "示例" : "申请"}</span></div><p className="muted">{provider.userId ? "有绑定操作账号" : "无绑定操作账号"}</p><Button variant="secondary" disabled={Boolean(busy)} onClick={() => void toggle(provider)}>{busy === `toggle:${provider.id}` ? "正在保存" : provider.isListed ? "下架" : "上架"}</Button></div>)}</div></Card>
  </div>;
}
