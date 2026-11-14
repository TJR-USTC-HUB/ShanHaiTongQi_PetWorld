"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";

type Booking = { id: string; status: string; provider: { businessName: string | null; type: string }; report?: { id: string; status: string } | null };
export function BookingView({ id }: { id: string }) {
  const [booking, setBooking] = useState<Booking | null>(null); const [error, setError] = useState("");
  useEffect(() => { fetch(`/api/bookings/${id}`).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "预约加载失败"); setBooking(body.data.booking); }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "预约加载失败")); }, [id]);
  if (error) return <ErrorState title={error} />;
  if (!booking) return <LoadingState title="正在加载预约" />;
  return <div className="stack"><Card><h2>预约状态：{booking.status}</h2><p className="muted">服务方：{booking.provider.businessName ?? "个人照护者"}</p></Card>{booking.report?.status === "confirmed" ? <Card><StatusCard type="success" title="服务报告已确认" description="可以查看报告并提交真实评价。" action={<Link className="text-link" href={`/service/report/${booking.report.id}`}>查看报告</Link>} /></Card> : <Card><StatusCard type="loading" title="服务仍在进行" description="照护者确认报告后，宠主才能查看。" /></Card>}</div>;
}
