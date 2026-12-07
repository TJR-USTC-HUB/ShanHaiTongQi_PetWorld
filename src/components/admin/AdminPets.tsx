"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";

type PetRow = { id: string; name: string; species: string; birthApprox: string | null; publicPrefs: { pocketSceneUrl?: string | null; pocketSceneLabel?: string | null }; owner: { displayName: string; phone: string | null }; _count: { ordersV13: number }; pocketTwin: { mode: string; remindersMuted: boolean; _count: { assets: number; stickers: number; postcards: number; voices: number } } | null };
type PocketItem = { id: string; label?: string; title?: string; storyText?: string; ownerContent?: string; replyContent?: string };
type PetDetail = Omit<PetRow, "pocketTwin"> & { profile: Record<string, unknown>; pocketTwin: { mode: string; remindersMuted: boolean; assets: PocketItem[]; stickers: PocketItem[]; postcards: PocketItem[]; voices: PocketItem[]; letters: PocketItem[] } | null; ordersV13: { id: string; status: string; serviceType: string; createdAt: string }[] };
const profileLabels = { coatColor: "毛色", weight: "体重", temperament: "性格", dietaryTaboo: "饮食禁忌", careReminders: "照护提醒" };
const textValue = (value: unknown) => Array.isArray(value) ? value.join("\n") : value == null ? "" : String(value);

export function AdminPets({ canDelete }: { canDelete: boolean }) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<PetRow[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<PetDetail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deleteReady, setDeleteReady] = useState(false);
  const selection = useRef(0);
  const load = useCallback(async () => {
    setLoading(true);
    try { const data = await adminRequest<{ pets: PetRow[]; total: number }>(`/api/admin/pets?${new URLSearchParams({ q: query, page: String(page), ...(mode ? { mode } : {}) })}`); setRows(data.pets); setTotal(data.total); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "宠物列表加载失败"); }
    finally { setLoading(false); }
  }, [query, mode, page]);
  useEffect(() => { void load(); }, [load]);
  async function open(id: string) {
    const token = ++selection.current;
    setError(""); setNotice(""); setDeleteReady(false); setSelected(null);
    try { const data = await adminRequest<{ pet: PetDetail }>(`/api/admin/pets/${encodeURIComponent(id)}`); if (token === selection.current) setSelected(data.pet); }
    catch (reason) { if (token === selection.current) setError(reason instanceof Error ? reason.message : "档案加载失败"); }
  }
  async function save(form: HTMLFormElement) {
    if (!selected) return;
    const values = new FormData(form);
    const profile: Record<string, unknown> = Object.fromEntries(Object.keys(profileLabels).map((key) => [key, values.get(key)]));
    // Preserve the stored value's type when editing array notes or numeric weights.
    for (const key of ["dietaryTaboo", "careReminders"]) if (Array.isArray(selected.profile[key])) profile[key] = String(values.get(key)).split("\n").map((value) => value.trim()).filter(Boolean);
    const body = { name: values.get("name"), species: values.get("species"), birthApprox: values.get("birthApprox"), profile: { ...profile, ...(typeof selected.profile.weight === "number" && String(values.get("weight")).trim() ? { weight: Number(values.get("weight")) } : {}) }, pocketSceneUrl: String(values.get("scene") || "").trim() || null, pocketSceneLabel: values.get("sceneLabel"), mode: values.get("mode"), remindersMuted: values.get("muted") === "on" };
    setBusy(true); setError(""); setNotice("");
    try { await adminRequest(`/api/admin/pets/${encodeURIComponent(selected.id)}`, { ...writeRequest(body), method: "PATCH" }); await open(selected.id); await load(); setNotice("宠物档案已保存"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!selected) return;
    setBusy(true); setError("");
    try { await adminRequest(`/api/admin/pets/${encodeURIComponent(selected.id)}`, { ...writeRequest({}), method: "DELETE" }); setSelected(null); setDeleteReady(false); await load(); setNotice("宠物已删除"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "删除失败"); }
    finally { setBusy(false); }
  }
  return <>
    <div className="admin-page-heading"><div><p className="admin-eyebrow">宠物档案</p><h1>宠物与口袋管理</h1><p className="admin-muted">管理宠物档案、场景与留念模式，回查关联订单。</p></div></div>
    {error && <p role="alert" className="admin-alert error">{error}</p>}{notice && <p role="status" className="admin-alert">{notice}</p>}
    <section className="admin-panel"><div className="admin-panel-heading"><h2>宠物列表</h2><span className="admin-muted">共 {total} 只</span></div>
      <form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setPage(1); setQuery(search.trim()); }}><input aria-label="搜索宠物或主人" placeholder="宠物名、品种、主人名或手机号" value={search} onChange={(event) => setSearch(event.target.value)} /><select aria-label="口袋模式" value={mode} onChange={(event) => { setMode(event.target.value); setPage(1); }}><option value="">全部模式</option><option value="POCKET">口袋陪伴</option><option value="KEEPSAKE">留念</option></select><button className="admin-button" type="submit">搜索</button><button className="admin-button" type="button" onClick={() => void load()}>刷新</button></form>
      {loading ? <p className="admin-empty">正在加载宠物…</p> : !rows.length ? <p className="admin-empty">暂无符合条件的宠物</p> : <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>宠物</th><th>种类 / 品种</th><th>主人</th><th>模式</th><th>场景</th><th>资产 / 贴纸 / 明信片 / 语音</th><th>订单</th><th>操作</th></tr></thead><tbody>{rows.map((pet) => <tr key={pet.id}><td>{pet.name}</td><td>{pet.species}</td><td>{pet.owner.displayName}<br />{pet.owner.phone || "未绑定手机"}</td><td>{pet.pocketTwin ? pet.pocketTwin.mode === "KEEPSAKE" ? "留念" : "口袋陪伴" : "未开启"}</td><td>{pet.publicPrefs.pocketSceneUrl ? "已设置" : "默认场景"}</td><td>{pet.pocketTwin ? [pet.pocketTwin._count.assets, pet.pocketTwin._count.stickers, pet.pocketTwin._count.postcards, pet.pocketTwin._count.voices].join(" / ") : "—"}</td><td>{pet._count.ordersV13}</td><td><button className="admin-button" disabled={busy} onClick={() => void open(pet.id)}>查看与编辑</button></td></tr>)}</tbody></table></div>}
      <div className="admin-actions admin-record-pagination"><button className="admin-button" disabled={page === 1 || loading} onClick={() => setPage(page - 1)}>上一页</button><span>第 {page} 页</span><button className="admin-button" disabled={page * 20 >= total || loading} onClick={() => setPage(page + 1)}>下一页</button></div>
    </section>
    {selected && <section className="admin-panel"><div className="admin-panel-heading"><h2>{selected.name} · 完整档案</h2><button className="admin-button" disabled={busy} onClick={() => { selection.current++; setSelected(null); }}>关闭</button></div>
      <form key={JSON.stringify(selected)} className="admin-form" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}><fieldset disabled={busy} className="admin-record-fields">
        <label className="admin-field">名字<input name="name" required maxLength={40} defaultValue={selected.name} /></label><label className="admin-field">种类 / 品种<input name="species" required maxLength={30} defaultValue={selected.species} /></label><label className="admin-field">大致生日<input name="birthApprox" maxLength={30} defaultValue={selected.birthApprox || ""} /></label>
        {Object.entries(profileLabels).map(([key, label]) => <label className="admin-field" key={key}>{label}<textarea name={key} maxLength={key === "weight" ? 40 : 2000} defaultValue={textValue(selected.profile[key])} /></label>)}
        <label className="admin-field">场景地址（留空重置）<input name="scene" defaultValue={selected.publicPrefs.pocketSceneUrl || ""} /></label><label className="admin-field">场景名称<input name="sceneLabel" maxLength={80} defaultValue={selected.publicPrefs.pocketSceneLabel || ""} /></label>
        <label className="admin-field">模式<select name="mode" defaultValue={selected.pocketTwin?.mode || "POCKET"}><option value="POCKET">口袋陪伴</option><option value="KEEPSAKE">留念</option></select></label><label className="admin-record-check"><input name="muted" type="checkbox" defaultChecked={selected.pocketTwin?.remindersMuted} />暂停口袋提醒</label>
      </fieldset><div className="admin-actions"><button className="admin-button primary" disabled={busy}>{busy ? "正在保存" : "保存档案"}</button></div></form>
      <div className="admin-section"><h3>其他档案字段</h3><dl className="admin-kv">{Object.entries(selected.profile).filter(([key]) => !(key in profileLabels)).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === "object" ? JSON.stringify(value) : textValue(value)}</dd></div>)}</dl></div>
      {selected.pocketTwin && <div className="admin-record-collections">{([ ["assets", "场景"], ["stickers", "贴纸"], ["postcards", "明信片"], ["voices", "语音"], ["letters", "留念信件"] ] as const).map(([key, label]) => <div className="admin-section" key={key}><h3>{label} · {selected.pocketTwin![key].length}</h3><div className="admin-list">{selected.pocketTwin![key].map((item) => <div className="admin-list-item" key={item.id}><strong>{item.label || item.title || shortId(item.id)}</strong><p>{item.storyText || item.ownerContent || ""}{item.replyContent && <p>{item.replyContent}</p>}</p></div>)}</div></div>)}</div>}
      <div className="admin-section"><h3>关联订单</h3>{selected.ordersV13.length ? selected.ordersV13.map((order) => <p key={order.id}><Link href={`/admin/orders/${encodeURIComponent(order.id)}`}>{shortId(order.id)}</Link> · {order.status} · {displayDate(order.createdAt)}</p>) : <p className="admin-muted">暂无关联订单</p>}</div>
      {canDelete && <div className="admin-section admin-actions">{deleteReady ? <><span>确认删除「{selected.name}」？</span><button className="admin-button danger" disabled={busy} onClick={() => void remove()}>确认删除</button><button className="admin-button" disabled={busy} onClick={() => setDeleteReady(false)}>取消</button></> : <button className="admin-button danger" disabled={busy} onClick={() => setDeleteReady(true)}>删除宠物</button>}</div>}
    </section>}
  </>;
}
