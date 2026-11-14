"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { Button, Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";

type Report = { id: string; bookingId: string; summary: string | null; status: "draft" | "confirmed"; evidenceRefs: { mediaIds?: string[] }; booking: { pet: { name: string }; status: string } };
export function ServiceReportView({ id }: { id: string }) {
  const [report, setReport] = useState<Report | null>(null); const [rating, setRating] = useState("5"); const [text, setText] = useState(""); const [message, setMessage] = useState(""); const [status, setStatus] = useState<"loading" | "ready" | "error">("loading"); const [reviewed, setReviewed] = useState(false);
  async function load() { const response = await fetch(`/api/service-reports/${id}`); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "报告加载失败"); setReport(body.data.report); setStatus("ready"); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load().catch((error: unknown) => { setMessage(error instanceof Error ? error.message : "报告加载失败"); setStatus("error"); }); }, [id]);
  async function review() { if (!report) return; try { const response = await fetch("/api/reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bookingId: report.bookingId, rating: Number(rating), text }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "评价失败"); setReviewed(true); } catch (error) { setMessage(error instanceof Error ? error.message : "评价失败"); } }
  if (status === "loading") return <LoadingState title="正在加载服务报告" />;
  if (status === "error" || !report) return <ErrorState title={message || "报告暂时不可见"} />;
  const mediaIds = Array.isArray(report.evidenceRefs?.mediaIds) ? report.evidenceRefs.mediaIds : [];
  return <div className="stack"><Card><h2>{report.booking.pet.name} 的服务报告</h2>{report.status === "confirmed" ? <><p>{report.summary}</p><p className="muted">报告已由照护者确认，以上内容来自实际勾选、备注和照片引用。</p>{mediaIds.length > 0 && <div className="quick-actions" aria-label="服务现场照片">{mediaIds.map((mediaId) => <Image key={mediaId} unoptimized src={`/api/media/${encodeURIComponent(mediaId)}`} alt="服务现场记录" width={360} height={240} style={{ width: "100%", height: "auto", borderRadius: 12 }} />)}</div>}</> : <StatusCard type="loading" title="报告尚未确认" description="照护者确认后，宠主才能查看。" />}</Card>{report.status === "confirmed" && !reviewed && <Card><h2>评价本次服务</h2><div className="form-stack"><label className="form-label">评分<select className="ui-input" value={rating} onChange={(event) => setRating(event.target.value)}><option value="5">5</option><option value="4">4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select></label><label className="form-label">文字评价<textarea className="ui-input" rows={4} value={text} onChange={(event) => setText(event.target.value)} /></label><Button onClick={review}>提交评价</Button></div></Card>}{reviewed && <StatusCard type="success" title="评价已提交" description="感谢你留下真实体验。" />}</div>;
}
