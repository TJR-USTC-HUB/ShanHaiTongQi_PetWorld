"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, Card, ErrorState, Input, LoadingState, StatusCard } from "@/components/ui";

type Pet = { id: string; name: string; species: string };
function asDateTimeLocal(value: string | null) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}
export function NewRequestForm() {
  const router = useRouter(); const params = useSearchParams();
  const [pets, setPets] = useState<Pet[]>([]); const [petId, setPetId] = useState(params.get("petId") ?? ""); const [type, setType] = useState(params.get("type") ?? "home_feeding"); const [district, setDistrict] = useState(params.get("district") ?? ""); const [startAt, setStartAt] = useState(asDateTimeLocal(params.get("startAt"))); const [note, setNote] = useState(params.get("note") ?? params.get("need") ?? params.get("description") ?? ""); const [budgetCny, setBudgetCny] = useState(""); const [status, setStatus] = useState<"loading" | "ready" | "error">("loading"); const [message, setMessage] = useState(""); const [saving, setSaving] = useState(false);
  useEffect(() => { fetch("/api/pets").then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "宠物列表加载失败"); const list = body.data.pets as Pet[]; setPets(list); setPetId((current) => current || list[0]?.id || ""); setStatus("ready"); }).catch((error: unknown) => { setMessage(error instanceof Error ? error.message : "宠物列表加载失败"); setStatus("error"); }); }, []);
  async function submit(event: React.FormEvent) { event.preventDefault(); setSaving(true); setMessage(""); try { const response = await fetch("/api/service-requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ petId, type, district, startAt: new Date(startAt).toISOString(), budgetCny: budgetCny || undefined, note }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "需求保存失败"); router.push(`/service/request/${body.data.request.id}`); } catch (error) { setMessage(error instanceof Error ? error.message : "需求保存失败"); } finally { setSaving(false); } }
  if (status === "loading") return <LoadingState title="正在加载需求表单" />;
  if (status === "error") return <ErrorState title={message || "需求表单暂时打不开"} />;
  return <form className="stack" onSubmit={submit}><Card><div className="form-stack"><label className="form-label">宠物<select className="ui-input" value={petId} onChange={(event) => setPetId(event.target.value)} required>{pets.map((pet) => <option key={pet.id} value={pet.id}>{pet.name} · {pet.species}</option>)}</select></label><label className="form-label">服务方式<select className="ui-input" value={type} onChange={(event) => setType(event.target.value)}><option value="home_feeding">上门喂养</option><option value="boarding">寄养托管</option></select></label><label className="form-label">开始时间<Input required type="datetime-local" value={startAt} onChange={(event) => setStartAt(event.target.value)} /></label><label className="form-label">服务区域<Input required value={district} onChange={(event) => setDistrict(event.target.value)} placeholder="例如：海淀区" /></label><label className="form-label">预算（元，可选）<Input type="number" min="0" step="0.01" value={budgetCny} onChange={(event) => setBudgetCny(event.target.value)} /></label><label className="form-label">补充要求<textarea className="ui-input" rows={5} value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：怕生，请按档案中的照护须知执行" /></label></div></Card>{message && <StatusCard type="error" title="需求没有保存" description={message} />}<Button type="submit" disabled={saving || !pets.length}>{saving ? "正在保存" : "保存需求并生成方案"}</Button></form>;
}
