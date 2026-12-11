"use client";

import { AdminListControls, AdminSortHeader, listConfig, useAdminList, createdDateFields } from "./AdminListControls";
import { AdminPager } from "./AdminPager";
import { AdminRecordDialog } from "./AdminRecordDialog";
import { AdminNativeDrawer } from "./AdminNativeDrawer";

import { useRef, useState } from "react";
import { adminRequest, displayDate, writeRequest } from "./client";
import "./admin-domain-lists.css";

type UserRow = { id: string; displayName: string; phone: string | null; walletCents: number; createdAt: string; oauthIdentities: { id: string; provider: string; displayName: string | null }[]; _count: { pets: number; ownedOrdersV13: number; sitterOrdersV13: number } };

const config = listConfig({
  path: "/api/admin/users", key: "users", sorts: ["displayName", "phone", "walletCents", "pets", "ownedOrders", "sitterOrders", "createdAt"],
  fields: [
    { name: "q", label: "搜索用户", placeholder: "昵称、手机号或知乎昵称" },
    { name: "zhihu", label: "知乎绑定", options: { bound: "已绑定", unbound: "未绑定" }, secondary: true },
    { name: "hasPets", label: "宠物档案", options: { yes: "有宠物", no: "无宠物" }, secondary: true },
    { name: "orderRole", label: "订单角色", options: { owner: "主人", sitter: "服务方", none: "无订单" }, secondary: true },
    ...createdDateFields,
  ],
});

// A retry key is bound to the exact payload; reusing it after a lost response prevents a double wallet adjustment.
type RetryKey = { signature: string; key: string };

export function AdminUsers({ canManage = false }: { canManage?: boolean }) {
  const list = useAdminList<UserRow>(config);
  const { items: users, total, loading, page, setPage, refresh: load } = list;
  const [dialog, setDialog] = useState<{ recordId?: string; create?: boolean } | null>(null);
  const [selected, setSelected] = useState<UserRow | null>(null);
  const [unlink, setUnlink] = useState("");
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const retryKeyRef = useRef<RetryKey | null>(null);
  function closePanel() { setSelected(null); setUnlink(""); setDelta(""); setReason(""); retryKeyRef.current = null; }
  async function save(form: HTMLFormElement) {
    if (!selected || busyRef.current) return;
    const values = new FormData(form);
    const deltaText = String(values.get("delta") || "").trim();
    const reasonText = String(values.get("reason") || "").trim();
    if (deltaText && !Number.isSafeInteger(Number(deltaText))) { setError("余额调整请输入整数分"); return; }
    if (deltaText && reasonText.length < 3) { setError("请填写余额调整原因（至少 3 个字）"); return; }
    if (deltaText && reasonText.length > 500) { setError("余额调整原因不能超过 500 个字"); return; }
    const payload: Record<string, unknown> = { displayName: values.get("displayName") };
    if (deltaText) { payload.walletDeltaCents = Number(deltaText); payload.walletAdjustmentReason = reasonText; }
    if (unlink) payload.unlinkOAuthId = unlink;
    const signature = JSON.stringify({ userId: selected.id, action: "USER_UPDATE", body: payload });
    const requestKey = retryKeyRef.current && retryKeyRef.current.signature === signature
      ? retryKeyRef.current.key
      : crypto.randomUUID();
    retryKeyRef.current = { signature, key: requestKey };
    busyRef.current = true;
    setBusy(true); setError(""); setNotice("");
    try {
      const init = writeRequest(payload);
      await adminRequest(`/api/admin/users/${encodeURIComponent(selected.id)}`, { ...init, method: "PATCH", headers: { ...init.headers, "Idempotency-Key": requestKey } });
      // Only clear the retry key once the server confirms the mutation succeeded.
      retryKeyRef.current = null;
      closePanel();
      load();
      setNotice("用户资料已保存，演示余额调整已留痕");
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">账号管理</p><h1>用户与账号管理</h1><p className="admin-muted">管理昵称、知乎绑定与演示余额。</p></div>{canManage ? <div className="admin-actions"><button type="button" className="admin-button primary" onClick={() => setDialog({ create: true })}>新增账号</button></div> : <span className="admin-badge trust">SIMULATED · 演示余额</span>}</div>
    {(error || list.error) && <p role="alert" className="admin-alert error">{error || list.error}</p>}{notice && <p role="status" className="admin-alert">{notice}</p>}
    <section className="admin-panel"><div className="admin-panel-heading"><h2>用户列表</h2><span className="admin-muted">共 {total} 人</span></div><AdminListControls list={list} />
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr>
          <AdminSortHeader field="displayName" label="昵称" list={list} />
          <AdminSortHeader field="phone" label="手机号" list={list} />
          <th>知乎绑定</th>
          <AdminSortHeader field="walletCents" label="演示余额" list={list} />
          <AdminSortHeader field="pets" label="宠物" list={list} />
          <AdminSortHeader field="ownedOrders" label="主人订单" list={list} />
          <AdminSortHeader field="sitterOrders" label="服务订单" list={list} />
          <AdminSortHeader field="createdAt" label="创建时间" list={list} />
          <th className="admin-actions-col">操作</th>
        </tr></thead><tbody>
          {users.map((user) => <tr key={user.id}><td><button type="button" className="admin-link-button" disabled={busy} onClick={() => { setSelected(user); setUnlink(""); setDelta(""); setReason(""); retryKeyRef.current = null; setError(""); setNotice(""); }}>{user.displayName}</button></td><td>{user.phone || "未绑定"}</td><td>{user.oauthIdentities.filter((identity) => identity.provider === "ZHIHU").map((identity) => identity.displayName || "已绑定").join("、") || "未绑定"}</td><td>¥{(user.walletCents / 100).toFixed(2)}</td><td>{user._count.pets}</td><td>{user._count.ownedOrdersV13}</td><td>{user._count.sitterOrdersV13}</td><td>{displayDate(user.createdAt)}</td><td className="admin-actions-col"><div className="admin-row-actions"><button className="admin-button" disabled={busy} onClick={() => { setSelected(user); setUnlink(""); setDelta(""); setReason(""); retryKeyRef.current = null; setError(""); setNotice(""); }}>管理账号</button>{canManage && <button type="button" className="admin-link-button" onClick={() => setDialog({ recordId: user.id })}>编辑资料</button>}{canManage && <button type="button" className="admin-link-button danger" onClick={() => setDialog({ recordId: user.id })}>删除</button>}</div></td></tr>)}
        </tbody></table></div>
        {loading ? <p className="admin-empty" role="status">正在加载用户…</p> : !users.length && !list.error && <p className="admin-empty">暂无符合条件的用户</p>}
      <AdminPager total={total} page={page} onPageChange={setPage} pageSize={list.pageSize} onPageSizeChange={list.setPageSize} disabled={loading} />
    </section>
    {canManage && dialog && <AdminRecordDialog resource="users" recordId={dialog.recordId} create={dialog.create} onClose={() => setDialog(null)} onChanged={load} />}
    {selected && <AdminNativeDrawer title="管理账号" busy={busy} onClose={closePanel}><div className="admin-panel-heading"><h2>{selected.displayName} · 账号设置</h2></div><form key={selected.id} className="admin-form" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}><fieldset disabled={busy} className="admin-record-fields"><label className="admin-field">昵称<input name="displayName" required maxLength={80} defaultValue={selected.displayName} /></label><label className="admin-field">演示余额增减（整数分，负数为扣减）<input name="delta" type="number" step="1" placeholder="不调整请留空" value={delta} onChange={(event) => setDelta(event.target.value)} /></label>{delta.trim() && <label className="admin-field">余额调整原因（至少 3 个字，审计留痕）<input name="reason" required minLength={3} maxLength={500} placeholder="如：客服补偿 / 演示重置" value={reason} onChange={(event) => setReason(event.target.value)} /></label>}</fieldset><p className="admin-muted">当前演示余额 ¥{(selected.walletCents / 100).toFixed(2)} · SIMULATED</p><div className="admin-section"><h3>绑定账号</h3>{selected.oauthIdentities.length ? selected.oauthIdentities.map((identity) => <label className="admin-record-check" key={identity.id}><input type="radio" name="unlink" disabled={busy} checked={unlink === identity.id} onChange={() => setUnlink(identity.id)} />解绑 {identity.provider === "ZHIHU" ? "知乎" : identity.provider} · {identity.displayName || "未设置昵称"}</label>) : <p className="admin-muted">暂无第三方绑定</p>}{unlink && <button className="admin-button" type="button" disabled={busy} onClick={() => setUnlink("")}>保留绑定</button>}</div><div className="admin-actions"><button className="admin-button primary" disabled={busy}>{busy ? "正在保存" : "保存账号设置"}</button></div></form></AdminNativeDrawer>}
  </>;
}
