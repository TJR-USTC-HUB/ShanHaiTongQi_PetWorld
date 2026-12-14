"use client";

import { AdminListControls, AdminSortHeader, listConfig, useAdminList, createdDateFields } from "./AdminListControls";
import { AdminPager } from "./AdminPager";
import { AdminRecordDialog } from "./AdminRecordDialog";
import { AdminNativeDrawer } from "./AdminNativeDrawer";
import { AdminBatchToolbar, AdminSelectCell, AdminSelectHeader, type BatchResultSummary } from "./AdminBatchToolbar";
import { useAdminSelection } from "./useAdminSelection";
import { batchRecoverableDelete } from "./adminBatchActions";

import { useMemo, useRef, useState } from "react";
import { adminRequest, displayDate, writeRequest } from "./client";
import "./admin-domain-lists.css";

type IdentityRole = "owner" | "sitter";
type UserRow = {
  id: string;
  displayName: string;
  phone: string | null;
  walletCents: number;
  createdAt: string;
  identityRole?: IdentityRole;
  providerSummary?: string | null;
  oauthIdentities: { id: string; provider: string; displayName: string | null }[];
  _count: { pets: number; ownedOrdersV13: number; sitterOrdersV13: number };
};

const config = listConfig({
  path: "/api/admin/users", key: "users", sorts: ["displayName", "phone", "walletCents", "pets", "ownedOrders", "sitterOrders", "createdAt"],
  fields: [
    { name: "q", label: "搜索用户", placeholder: "昵称或手机号" },
    { name: "hasPets", label: "宠物档案", options: { yes: "有宠物", no: "无宠物" }, secondary: true },
    { name: "orderRole", label: "订单角色", options: { owner: "主人", sitter: "服务方", none: "无订单" }, secondary: true },
    ...createdDateFields,
  ],
});

// A retry key is bound to the exact payload; reusing it after a lost response prevents a double wallet adjustment.
type RetryKey = { signature: string; key: string };

function identityLabel(role: IdentityRole | undefined) {
  return role === "sitter" ? "宠托师" : "主人";
}

export function AdminUsers({ canManage = false }: { canManage?: boolean }) {
  const list = useAdminList<UserRow>(config);
  const { items: users, total, loading, page, setPage, refresh: load } = list;
  const [dialog, setDialog] = useState<{ recordId?: string; create?: boolean } | null>(null);
  const [selected, setSelected] = useState<UserRow | null>(null);
  const [identityRole, setIdentityRole] = useState<IdentityRole>("owner");
  const [unlink, setUnlink] = useState("");
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const retryKeyRef = useRef<RetryKey | null>(null);
  const pageIds = useMemo(() => users.map((user) => user.id), [users]);
  const selectionResetKey = `${list.page}|${list.pageSize}|${list.sortBy ?? ""}|${list.sortDir}|${JSON.stringify(list.filters)}`;
  const selection = useAdminSelection(pageIds, selectionResetKey);
  const [batchReason, setBatchReason] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [batchSummary, setBatchSummary] = useState<BatchResultSummary | null>(null);

  async function runBatchDelete() {
    if (!canManage || batchBusy || selection.selectedIds.length === 0) return;
    if (batchReason.trim().length < 3) {
      setBatchError("请填写至少 3 个字的批量删除原因");
      return;
    }
    setBatchBusy(true);
    setBatchError("");
    setBatchSummary(null);
    try {
      const summary = await batchRecoverableDelete("users", selection.selectedIds, batchReason);
      setBatchSummary(summary);
      selection.clear();
      setBatchReason("");
      load();
    } catch (batchErr) {
      setBatchError(batchErr instanceof Error ? batchErr.message : "批量删除失败");
    } finally {
      setBatchBusy(false);
    }
  }

  function openUser(user: UserRow) {
    setSelected(user);
    setIdentityRole(user.identityRole === "sitter" ? "sitter" : "owner");
    setUnlink("");
    setDelta("");
    setReason("");
    retryKeyRef.current = null;
    setError("");
    setNotice("");
  }

  function closePanel() {
    setSelected(null);
    setUnlink("");
    setDelta("");
    setReason("");
    retryKeyRef.current = null;
  }

  async function save(form: HTMLFormElement) {
    if (!selected || busyRef.current) return;
    const values = new FormData(form);
    const deltaText = String(values.get("delta") || "").trim();
    const reasonText = String(values.get("reason") || "").trim();
    const nextIdentity = String(values.get("identityRole") || identityRole) as IdentityRole;
    if (nextIdentity !== "owner" && nextIdentity !== "sitter") { setError("请选择用户身份"); return; }
    if (deltaText && !Number.isSafeInteger(Number(deltaText))) { setError("余额调整请输入整数分"); return; }
    if (deltaText && reasonText.length < 3) { setError("请填写余额调整原因（至少 3 个字）"); return; }
    if (deltaText && reasonText.length > 500) { setError("余额调整原因不能超过 500 个字"); return; }
    const payload: Record<string, unknown> = { displayName: values.get("displayName") };
    if (nextIdentity !== selected.identityRole) payload.identityRole = nextIdentity;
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
      retryKeyRef.current = null;
      closePanel();
      load();
      setNotice(payload.identityRole ? "用户身份已更新并留痕" : "用户资料已保存，演示余额调整已留痕");
    }
    catch (saveError) { setError(saveError instanceof Error ? saveError.message : "保存失败"); }
    finally { busyRef.current = false; setBusy(false); }
  }

  return <>
    <div className="admin-page-heading">
      <div>
        <p className="admin-eyebrow">账号管理</p>
        <h1>用户与账号管理</h1>
        <p className="admin-muted">管理昵称、用户身份（主人 / 宠托师）与演示余额。</p>
      </div>
      {canManage
        ? <div className="admin-actions"><button type="button" className="admin-button primary" onClick={() => setDialog({ create: true })}>新增账号</button></div>
        : <span className="admin-badge trust">SIMULATED · 演示余额</span>}
    </div>
    {(error || list.error) && <p role="alert" className="admin-alert error">{error || list.error}</p>}
    {notice && <p role="status" className="admin-alert">{notice}</p>}
    <section className="admin-panel">
      <div className="admin-panel-heading"><h2>用户列表</h2><span className="admin-muted">共 {total} 人</span></div>
      <AdminListControls
        list={list}
        trailing={canManage ? (
          <AdminBatchToolbar
            selectedCount={selection.selectedCount}
            busy={batchBusy}
            reason={batchReason}
            onReasonChange={setBatchReason}
            reasonPlaceholder="批量可恢复删除原因（至少 3 个字）"
            onClear={selection.clear}
            primaryLabel="批量可恢复删除"
            primaryDanger
            onPrimary={() => void runBatchDelete()}
            summary={batchSummary}
            error={batchError}
          />
        ) : undefined}
      />
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr>
        {canManage && (
          <AdminSelectHeader
            checked={selection.allPageSelected}
            indeterminate={selection.somePageSelected}
            disabled={batchBusy || loading || users.length === 0}
            onChange={selection.togglePage}
          />
        )}
        <AdminSortHeader field="displayName" label="昵称" list={list} />
        <AdminSortHeader field="phone" label="手机号" list={list} />
        <th>身份</th>
        <AdminSortHeader field="walletCents" label="演示余额" list={list} />
        <AdminSortHeader field="pets" label="宠物" list={list} />
        <AdminSortHeader field="ownedOrders" label="主人订单" list={list} />
        <AdminSortHeader field="sitterOrders" label="服务订单" list={list} />
        <AdminSortHeader field="createdAt" label="创建时间" list={list} />
        <th className="admin-actions-col">操作</th>
      </tr></thead><tbody>
        {users.map((user) => (
          <tr key={user.id}>
            {canManage && (
              <AdminSelectCell
                checked={selection.isSelected(user.id)}
                disabled={batchBusy}
                onChange={() => selection.toggle(user.id)}
                label={`选择 ${user.displayName}`}
              />
            )}
            <td><button type="button" className="admin-link-button" disabled={busy || batchBusy} onClick={() => openUser(user)}>{user.displayName}</button></td>
            <td>{user.phone || "未绑定"}</td>
            <td>{identityLabel(user.identityRole)}{user.providerSummary ? ` · ${user.providerSummary}` : ""}</td>
            <td>¥{(user.walletCents / 100).toFixed(2)}</td>
            <td>{user._count.pets}</td>
            <td>{user._count.ownedOrdersV13}</td>
            <td>{user._count.sitterOrdersV13}</td>
            <td>{displayDate(user.createdAt)}</td>
            <td className="admin-actions-col">
              <div className="admin-row-actions">
                <button type="button" className="admin-button" disabled={busy || batchBusy} onClick={() => openUser(user)}>管理</button>
                {canManage && <button type="button" className="admin-button ghost" disabled={batchBusy} onClick={() => setDialog({ recordId: user.id })}>维护</button>}
                {canManage && <button type="button" className="admin-button danger" disabled={batchBusy} onClick={() => setDialog({ recordId: user.id })}>删除</button>}
              </div>
            </td>
          </tr>
        ))}
      </tbody></table></div>
      {loading ? <p className="admin-empty" role="status">正在加载用户…</p> : !users.length && !list.error && <p className="admin-empty">暂无符合条件的用户</p>}
      <AdminPager total={total} page={page} onPageChange={setPage} pageSize={list.pageSize} onPageSizeChange={list.setPageSize} disabled={loading} />
    </section>
    {canManage && dialog && <AdminRecordDialog resource="users" recordId={dialog.recordId} create={dialog.create} onClose={() => setDialog(null)} onChanged={load} />}
    {selected && (
      <AdminNativeDrawer title="管理账号" busy={busy} onClose={closePanel}>
        <div className="admin-panel-heading"><h2>{selected.displayName} · 账号设置</h2></div>
        <form key={selected.id} className="admin-form" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
          <fieldset disabled={busy} className="admin-record-fields">
            <label className="admin-field">昵称<input name="displayName" required maxLength={80} defaultValue={selected.displayName} /></label>
            <label className="admin-field">用户身份
              <select name="identityRole" value={identityRole} onChange={(event) => setIdentityRole(event.target.value as IdentityRole)}>
                <option value="owner">仅主人</option>
                <option value="sitter">宠托师（可接单）</option>
              </select>
            </label>
            <p className="admin-muted">设为宠托师会开通已通过、可接单的服务者档案；改回仅主人会停用档案（有进行中服务单时拒绝）。</p>
            <label className="admin-field">演示余额增减（整数分，负数为扣减）
              <input name="delta" type="number" step="1" placeholder="不调整请留空" value={delta} onChange={(event) => setDelta(event.target.value)} />
            </label>
            {delta.trim() && (
              <label className="admin-field">余额调整原因（至少 3 个字，审计留痕）
                <input name="reason" required minLength={3} maxLength={500} placeholder="如：客服补偿 / 演示重置" value={reason} onChange={(event) => setReason(event.target.value)} />
              </label>
            )}
          </fieldset>
          <p className="admin-muted">当前演示余额 ¥{(selected.walletCents / 100).toFixed(2)} · SIMULATED · 当前身份 {identityLabel(selected.identityRole)}</p>
          <div className="admin-section">
            <h3>绑定账号</h3>
            {selected.oauthIdentities.length
              ? selected.oauthIdentities.map((identity) => (
                <label className="admin-record-check" key={identity.id}>
                  <input type="radio" name="unlink" disabled={busy} checked={unlink === identity.id} onChange={() => setUnlink(identity.id)} />
                  解绑 {identity.provider} · {identity.displayName || "未设置昵称"}
                </label>
              ))
              : <p className="admin-muted">暂无第三方绑定</p>}
            {unlink && <button className="admin-button" type="button" disabled={busy} onClick={() => setUnlink("")}>保留绑定</button>}
          </div>
          <div className="admin-actions">
            <button className="admin-button primary" disabled={busy}>{busy ? "正在保存" : "保存账号设置"}</button>
          </div>
        </form>
      </AdminNativeDrawer>
    )}
  </>;
}
