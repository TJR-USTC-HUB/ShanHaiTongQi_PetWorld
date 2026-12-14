"use client";

import { AdminListControls, AdminSortHeader, listConfig, useAdminList, createdDateFields } from "./AdminListControls";
import { AdminPager } from "./AdminPager";
import { AdminNativeDrawer } from "./AdminNativeDrawer";
import { AdminRecordDialog } from "./AdminRecordDialog";
import { AdminBatchToolbar, AdminSelectCell, AdminSelectHeader, type BatchResultSummary } from "./AdminBatchToolbar";
import { useAdminSelection } from "./useAdminSelection";
import { batchRecoverableDelete } from "./adminBatchActions";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { adminRequest, displayDate, shortId, writeRequest } from "./client";
import "./admin-native-drawer.css";
import "./admin-domain-lists.css";

type PetRow = { id: string; name: string; species: string; birthApprox: string | null; createdAt?: string; publicPrefs: { pocketSceneUrl?: string | null; pocketSceneLabel?: string | null }; owner: { displayName: string; phone: string | null }; _count: { ordersV13: number }; pocketTwin: { mode: string; remindersMuted: boolean; _count: { assets: number; stickers: number; postcards: number; voices: number } } | null };
type PocketItem = { id: string; label?: string; title?: string; storyText?: string; ownerContent?: string; replyContent?: string };
type PetDetail = Omit<PetRow, "pocketTwin"> & { profile: Record<string, unknown>; pocketTwin: { mode: string; remindersMuted: boolean; assets: PocketItem[]; stickers: PocketItem[]; postcards: PocketItem[]; voices: PocketItem[]; letters: PocketItem[] } | null; ordersV13: { id: string; status: string; serviceType: string; createdAt: string }[] };
const profileLabels = { coatColor: "毛色", weight: "体重", temperament: "性格", dietaryTaboo: "饮食禁忌", careReminders: "照护提醒" };
const textValue = (value: unknown) => Array.isArray(value) ? value.join("\n") : value == null ? "" : String(value);

const config = listConfig({
  path: "/api/admin/pets", key: "pets", sorts: ["name", "species", "orders", "birthApprox", "createdAt"],
  fields: [
    { name: "q", label: "搜索宠物或主人", placeholder: "宠物名、品种、主人名或手机号" },
    { name: "mode", label: "口袋模式", options: { POCKET: "口袋陪伴", KEEPSAKE: "留念" } },
    { name: "species", label: "种类 / 品种", placeholder: "输入种类或品种", secondary: true },
    ...createdDateFields,
  ],
});

type DialogState = { kind: "create" } | { kind: "maintenance"; petId: string } | null;

export function AdminPets({ canDelete }: { canDelete: boolean }) {
  const list = useAdminList<PetRow>(config);
  const { items: rows, total, loading, page, setPage, refresh: load } = list;
  const [selected, setSelected] = useState<PetDetail | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const selection = useRef(0);
  const pageIds = useMemo(() => rows.map((pet) => pet.id), [rows]);
  const selectionResetKey = `${list.page}|${list.pageSize}|${list.sortBy ?? ""}|${list.sortDir}|${JSON.stringify(list.filters)}`;
  const rowSelection = useAdminSelection(pageIds, selectionResetKey);
  const [batchReason, setBatchReason] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [batchSummary, setBatchSummary] = useState<BatchResultSummary | null>(null);

  async function runBatchDelete() {
    if (!canDelete || batchBusy || rowSelection.selectedIds.length === 0) return;
    if (batchReason.trim().length < 3) {
      setBatchError("请填写至少 3 个字的批量删除原因");
      return;
    }
    setBatchBusy(true);
    setBatchError("");
    setBatchSummary(null);
    try {
      const summary = await batchRecoverableDelete("pets", rowSelection.selectedIds, batchReason);
      setBatchSummary(summary);
      rowSelection.clear();
      setBatchReason("");
      load();
    } catch (batchErr) {
      setBatchError(batchErr instanceof Error ? batchErr.message : "批量删除失败");
    } finally {
      setBatchBusy(false);
    }
  }
  async function open(id: string) {
    const token = ++selection.current;
    setError(""); setNotice(""); setSelected(null);
    try {
      const data = await adminRequest<{ pet: PetDetail }>(`/api/admin/pets/${encodeURIComponent(id)}`);
      if (token === selection.current) { setSelected(data.pet); setDrawerOpen(true); }
    }
    catch (reason) { if (token === selection.current) setError(reason instanceof Error ? reason.message : "档案加载失败"); }
  }
  function closeDrawer() { selection.current++; setDrawerOpen(false); setSelected(null); }
  async function save(form: HTMLFormElement) {
    if (!selected) return;
    const values = new FormData(form);
    const profile: Record<string, unknown> = Object.fromEntries(Object.keys(profileLabels).map((key) => [key, values.get(key)]));
    // Preserve the stored value's type when editing array notes or numeric weights.
    for (const key of ["dietaryTaboo", "careReminders"]) if (Array.isArray(selected.profile[key])) profile[key] = String(values.get(key)).split("\n").map((value) => value.trim()).filter(Boolean);
    // Mode is read-only in this admin view (owner-confirmed only); omit it from
    // the save body so the stored per-pet mode is never altered from here.
    const body = { name: values.get("name"), species: values.get("species"), birthApprox: values.get("birthApprox"), profile: { ...profile, ...(typeof selected.profile.weight === "number" && String(values.get("weight")).trim() ? { weight: Number(values.get("weight")) } : {}) }, pocketSceneUrl: String(values.get("scene") || "").trim() || null, pocketSceneLabel: values.get("sceneLabel"), remindersMuted: values.get("muted") === "on" };
    setBusy(true); setError(""); setNotice("");
    try { await adminRequest(`/api/admin/pets/${encodeURIComponent(selected.id)}`, { ...writeRequest(body), method: "PATCH" }); await open(selected.id); load(); setNotice("宠物档案已保存"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setBusy(false); }
  }
  function openMaintenance(petId: string) {
    // Close the drawer first so the maintenance dialog never stacks on top of it.
    closeDrawer();
    // Store the id first, then open the generic dialog so preview-delete/restore
    // always target the intended record.
    setDialog({ kind: "maintenance", petId });
  }
  return <>
    <div className="admin-page-heading"><div><p className="admin-eyebrow">宠物档案</p><h1>宠物与口袋管理</h1><p className="admin-muted">管理宠物档案、场景与留念模式，回查关联订单。</p></div>
      <div className="admin-actions"><button className="admin-button primary" disabled={busy} onClick={() => setDialog({ kind: "create" })}>新增宠物</button></div>
    </div>
    {(error || list.error) && <p role="alert" className="admin-alert error">{error || list.error}</p>}{notice && <p role="status" className="admin-alert">{notice}</p>}
    <section className="admin-panel"><div className="admin-panel-heading"><h2>宠物列表</h2><span className="admin-muted">共 {total} 只</span></div>
      <AdminListControls
        list={list}
        trailing={canDelete ? (
          <AdminBatchToolbar
            selectedCount={rowSelection.selectedCount}
            busy={batchBusy}
            reason={batchReason}
            onReasonChange={setBatchReason}
            reasonPlaceholder="批量可恢复删除原因（至少 3 个字）"
            onClear={rowSelection.clear}
            primaryLabel="批量可恢复删除"
            primaryDanger
            onPrimary={() => void runBatchDelete()}
            summary={batchSummary}
            error={batchError}
          />
        ) : undefined}
      />
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr>
          {canDelete && (
            <AdminSelectHeader
              checked={rowSelection.allPageSelected}
              indeterminate={rowSelection.somePageSelected}
              disabled={batchBusy || loading || rows.length === 0}
              onChange={rowSelection.togglePage}
            />
          )}
          <AdminSortHeader field="name" label="宠物" list={list} />
          <AdminSortHeader field="species" label="种类 / 品种" list={list} />
          <th>主人</th>
          <th>模式</th>
          <th>场景</th>
          <th>资产 / 贴纸 / 明信片 / 语音</th>
          <AdminSortHeader field="orders" label="订单" list={list} />
          <AdminSortHeader field="birthApprox" label="大致生日" list={list} />
          <AdminSortHeader field="createdAt" label="创建时间" list={list} />
          <th>操作</th>
        </tr></thead><tbody>
          {rows.map((pet) => (
            <tr key={pet.id}>
              {canDelete && (
                <AdminSelectCell
                  checked={rowSelection.isSelected(pet.id)}
                  disabled={batchBusy}
                  onChange={() => rowSelection.toggle(pet.id)}
                  label={`选择 ${pet.name}`}
                />
              )}
              <td><button type="button" className="admin-button ghost" disabled={busy || batchBusy} onClick={() => void open(pet.id)} aria-label={`打开 ${pet.name} 档案`}>{pet.name}</button></td>
              <td>{pet.species}</td>
              <td>{pet.owner.displayName}<br />{pet.owner.phone || "未绑定手机"}</td>
              <td>{pet.pocketTwin ? pet.pocketTwin.mode === "KEEPSAKE" ? "留念" : "口袋陪伴" : "未开启"}</td>
              <td>{pet.publicPrefs.pocketSceneUrl ? "已设置" : "默认场景"}</td>
              <td>{pet.pocketTwin ? [pet.pocketTwin._count.assets, pet.pocketTwin._count.stickers, pet.pocketTwin._count.postcards, pet.pocketTwin._count.voices].join(" / ") : "—"}</td>
              <td>{pet._count.ordersV13}</td>
              <td>{pet.birthApprox?.slice(0, 10) || "—"}</td>
              <td>{displayDate(pet.createdAt)}</td>
              <td>
                <div className="admin-row-actions">
                  <button type="button" className="admin-button" disabled={busy || batchBusy} onClick={() => void open(pet.id)}>打开</button>
                  {canDelete && <button type="button" className="admin-button ghost" disabled={batchBusy} onClick={() => setDialog({ kind: "maintenance", petId: pet.id })}>维护</button>}
                  {canDelete && <button type="button" className="admin-button danger" disabled={batchBusy} onClick={() => { setSelected(null); setDrawerOpen(false); selection.current++; setDialog({ kind: "maintenance", petId: pet.id }); }}>删除</button>}
                </div>
              </td>
            </tr>
          ))}
        </tbody></table></div>
        {loading ? <p className="admin-empty" role="status">正在加载宠物…</p> : !rows.length && !list.error && <p className="admin-empty">暂无符合条件的宠物</p>}
      <AdminPager total={total} page={page} onPageChange={setPage} pageSize={list.pageSize} onPageSizeChange={list.setPageSize} disabled={loading} />
    </section>
    {selected && drawerOpen && <AdminNativeDrawer title={`${selected.name} · 完整档案`} onClose={closeDrawer} busy={busy}>
      <form key={JSON.stringify(selected)} className="admin-form" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}><fieldset disabled={busy} className="admin-record-fields">
        <label className="admin-field">名字<input name="name" required maxLength={40} defaultValue={selected.name} /></label><label className="admin-field">种类 / 品种<input name="species" required maxLength={30} defaultValue={selected.species} /></label><label className="admin-field">大致生日<input name="birthApprox" maxLength={30} defaultValue={selected.birthApprox || ""} /></label>
        {Object.entries(profileLabels).map(([key, label]) => <label className="admin-field" key={key}>{label}<textarea name={key} maxLength={key === "weight" ? 40 : 2000} defaultValue={textValue(selected.profile[key])} /></label>)}
        <label className="admin-field">场景地址（留空重置）<input name="scene" defaultValue={selected.publicPrefs.pocketSceneUrl || ""} /></label><label className="admin-field">场景名称<input name="sceneLabel" maxLength={80} defaultValue={selected.publicPrefs.pocketSceneLabel || ""} /></label>
        <label className="admin-field">模式（仅查看，切换请由宠物主人确认）<input readOnly value={selected.pocketTwin?.mode === "KEEPSAKE" ? "留念" : selected.pocketTwin ? "口袋陪伴" : "未开启"} /></label><label className="admin-record-check"><input name="muted" type="checkbox" defaultChecked={selected.pocketTwin?.remindersMuted} />暂停口袋提醒</label>
      </fieldset><div className="admin-actions"><button className="admin-button primary" disabled={busy}>{busy ? "正在保存" : "保存档案"}</button></div></form>
      <div className="admin-section"><h3>其他档案字段</h3><dl className="admin-kv">{Object.entries(selected.profile).filter(([key]) => !(key in profileLabels)).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === "object" ? JSON.stringify(value) : textValue(value)}</dd></div>)}</dl></div>
      {selected.pocketTwin && <div className="admin-record-collections">{([ ["assets", "场景"], ["stickers", "贴纸"], ["postcards", "明信片"], ["voices", "语音"], ["letters", "留念信件"] ] as const).map(([key, label]) => <div className="admin-section" key={key}><h3>{label} · {selected.pocketTwin![key].length}</h3><div className="admin-list">{selected.pocketTwin![key].map((item) => <div className="admin-list-item" key={item.id}><strong>{item.label || item.title || shortId(item.id)}</strong><p>{item.storyText || item.ownerContent || ""}{item.replyContent && <p>{item.replyContent}</p>}</p></div>)}</div></div>)}</div>}
      <div className="admin-section"><h3>关联订单</h3>{selected.ordersV13.length ? selected.ordersV13.map((order) => <p key={order.id}><Link href={`/admin/orders/${encodeURIComponent(order.id)}`}>{shortId(order.id)}</Link> · {order.status} · {displayDate(order.createdAt)}</p>) : <p className="admin-muted">暂无关联订单</p>}</div>
      {canDelete && <div className="admin-section admin-actions"><button className="admin-button danger" disabled={busy} onClick={() => openMaintenance(selected.id)}>数据维护</button></div>}
    </AdminNativeDrawer>}
    {dialog?.kind === "create" && <AdminRecordDialog resource="pets" create onClose={() => setDialog(null)} onChanged={() => { load(); setNotice("宠物记录已更新"); }} />}
    {dialog?.kind === "maintenance" && <AdminRecordDialog resource="pets" recordId={dialog.petId} onClose={() => { setDialog(null); setDrawerOpen(false); setSelected(null); selection.current++; load(); }} onChanged={load} />}
  </>;
}
