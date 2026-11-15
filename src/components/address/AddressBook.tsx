"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button, Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";
import type { ServiceAddressView } from "@/lib/contracts/service-address";

type Form = { label: "家" | "公司" | "其他"; district: "海淀区" | "朝阳区"; detail: string; isDefault: boolean };
const blank: Form = { label: "家", district: "海淀区", detail: "", isDefault: false };

async function responseData(response: Response) {
  const body = await response.json().catch(() => null) as { data?: unknown; error?: { message?: string } } | null;
  if (!response.ok) throw new Error(body?.error?.message ?? "地址操作没有完成，请重试");
  return body?.data as Record<string, unknown> | undefined;
}

export function AddressBook({ conversationId }: { conversationId?: string }) {
  const [addresses, setAddresses] = useState<ServiceAddressView[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const data = await responseData(await fetch("/api/addresses", { cache: "no-store" }));
    setAddresses(Array.isArray(data?.addresses) ? data.addresses as ServiceAddressView[] : []);
    setStatus("ready");
  }, []);
  useEffect(() => { void load().catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : "地址簿暂时打不开"); setStatus("error"); }); }, [load]);

  const openNew = () => { setEditingId(null); setForm({ ...blank, isDefault: addresses.length === 0 }); setShowForm(true); setError(""); setNotice(""); };
  const openEdit = (address: ServiceAddressView) => { setEditingId(address.id); setForm({ label: address.label, district: address.district, detail: address.detail, isDefault: address.isDefault }); setShowForm(true); setError(""); setNotice(""); };
  const save = async () => {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const path = editingId ? `/api/addresses/${encodeURIComponent(editingId)}` : "/api/addresses";
      await responseData(await fetch(path, { method: editingId ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form) }));
      await load(); setShowForm(false); setNotice(editingId ? "地址已更新；已有订单仍保留选用时的地址" : "地址已保存，可以在本次服务中选用");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "地址没有保存"); }
    finally { setBusy(false); }
  };
  const choose = async (address: ServiceAddressView) => {
    if (!conversationId || busy) return;
    setBusy(true); setError("");
    try {
      await responseData(await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ addressId: address.id }) }));
      window.location.assign(`/assistant?conversationId=${encodeURIComponent(conversationId)}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "服务地址没有选中"); setBusy(false); }
  };
  const makeDefault = async (address: ServiceAddressView) => {
    if (busy || address.isDefault) return;
    setBusy(true); setError("");
    try {
      await responseData(await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ isDefault: true }) }));
      await load(); setNotice("默认地址已更新");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "默认地址没有更新"); }
    finally { setBusy(false); }
  };
  const remove = async (address: ServiceAddressView) => {
    if (busy || !window.confirm(`删除“${address.label}”地址？已创建的订单地址不会改变。`)) return;
    setBusy(true); setError("");
    try {
      await responseData(await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, { method: "DELETE" }));
      await load(); setNotice("地址已删除；已有订单仍保留选用时的地址");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "地址没有删除"); }
    finally { setBusy(false); }
  };

  if (status === "loading") return <LoadingState title="正在打开服务地址" />;
  if (status === "error") return <ErrorState title={error || "地址簿暂时打不开"} />;
  return <div className="stack address-book">
    <Card><div className="section-heading"><h2>{conversationId ? "选择本次服务地址" : "我的服务地址"}</h2><Button variant="secondary" onClick={openNew} disabled={busy}>新增地址</Button></div><p className="muted">目前支持北京市海淀区、朝阳区。手填地址用于上门，不参与精确定位；候选距离按区中心估算。</p></Card>
    {error && <StatusCard type="error" title="操作没有完成" description={error} />}{notice && <StatusCard type="success" title={notice} />}
    {showForm && <Card><h2>{editingId ? "编辑地址" : "新增地址"}</h2><div className="form-stack address-form">
      <fieldset><legend>地址标签</legend><div className="address-labels">{(["家", "公司", "其他"] as const).map((label) => <label key={label}><input type="radio" name="address-label" checked={form.label === label} onChange={() => setForm((current) => ({ ...current, label }))} /> {label}</label>)}</div></fieldset>
      <label>城市<input className="ui-input" value="北京市" disabled /></label>
      <label>服务区域<select className="ui-input" value={form.district} onChange={(event) => setForm((current) => ({ ...current, district: event.target.value as Form["district"] }))}><option>海淀区</option><option>朝阳区</option></select></label>
      <label>详细地址<textarea className="ui-input" rows={3} maxLength={160} value={form.detail} onChange={(event) => setForm((current) => ({ ...current, detail: event.target.value }))} placeholder="街道、楼栋、单元、门牌号" /></label>
      <label><input type="checkbox" checked={form.isDefault} onChange={(event) => setForm((current) => ({ ...current, isDefault: event.target.checked }))} /> 设为默认地址</label>
      <div className="quick-actions"><Button onClick={() => void save()} disabled={busy || form.detail.trim().length < 5}>{busy ? "正在保存" : "保存地址"}</Button><Button variant="secondary" onClick={() => setShowForm(false)} disabled={busy}>取消</Button></div>
    </div></Card>}
    {addresses.map((address) => <Card key={address.id}><div className="section-heading"><h2>{address.label} {address.isDefault && <span className="tag tag-soft">默认</span>}</h2>{address.lastUsedAt && <span className="muted">最近使用</span>}</div><p>{address.city}{address.district}{address.detail}</p><div className="quick-actions">{conversationId && <Button onClick={() => void choose(address)} disabled={busy}>{busy ? "正在选择" : "使用此地址"}</Button>}<Button variant="secondary" onClick={() => openEdit(address)} disabled={busy}>编辑</Button>{!address.isDefault && <Button variant="secondary" onClick={() => void makeDefault(address)} disabled={busy}>设为默认</Button>}<Button variant="secondary" onClick={() => void remove(address)} disabled={busy}>删除</Button></div></Card>)}
    {!addresses.length && <Card><p>还没有保存的地址。</p><Button onClick={openNew}>添加第一个地址</Button></Card>}
    <Link className="text-link" href={conversationId ? `/assistant?conversationId=${encodeURIComponent(conversationId)}` : "/me"}>← 返回{conversationId ? "对话" : "我的"}</Link>
  </div>;
}
