"use client";

import { useCallback, useEffect, useState } from "react";
import { adminRequest, writeRequest } from "./client";

type UserRow = { id: string; displayName: string; phone: string | null; walletCents: number; oauthIdentities: { id: string; provider: string; displayName: string | null }[]; _count: { pets: number; ownedOrdersV13: number; sitterOrdersV13: number } };

export function AdminUsers() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<UserRow | null>(null);
  const [unlink, setUnlink] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try { const data = await adminRequest<{ users: UserRow[]; total: number }>(`/api/admin/users?${new URLSearchParams({ q: query, page: String(page) })}`); setUsers(data.users); setTotal(data.total); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "用户加载失败"); }
    finally { setLoading(false); }
  }, [query, page]);
  useEffect(() => { void load(); }, [load]);
  async function save(form: HTMLFormElement) {
    if (!selected) return;
    const values = new FormData(form);
    const delta = String(values.get("delta") || "").trim();
    if (delta && !Number.isSafeInteger(Number(delta))) { setError("余额调整请输入整数分"); return; }
    setBusy(true); setError(""); setNotice("");
    try { await adminRequest(`/api/admin/users/${encodeURIComponent(selected.id)}`, { ...writeRequest({ displayName: values.get("displayName"), ...(delta ? { walletDeltaCents: Number(delta) } : {}), ...(unlink ? { unlinkOAuthId: unlink } : {}) }), method: "PATCH" }); setSelected(null); setUnlink(""); await load(); setNotice("用户资料已保存，演示余额调整已留痕"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setBusy(false); }
  }
  return <><div className="admin-page-heading"><div><p className="admin-eyebrow">账号管理</p><h1>用户与账号管理</h1><p className="admin-muted">管理昵称、知乎绑定与演示余额。</p></div><span className="admin-badge trust">SIMULATED · 演示余额</span></div>
    {error && <p role="alert" className="admin-alert error">{error}</p>}{notice && <p role="status" className="admin-alert">{notice}</p>}
    <section className="admin-panel"><div className="admin-panel-heading"><h2>用户列表</h2><span className="admin-muted">共 {total} 人</span></div><form className="admin-toolbar" onSubmit={(event) => { event.preventDefault(); setPage(1); setQuery(search.trim()); }}><input aria-label="搜索用户" placeholder="昵称、手机号或知乎昵称" value={search} onChange={(event) => setSearch(event.target.value)} /><button className="admin-button">搜索</button><button className="admin-button" type="button" onClick={() => void load()}>刷新</button></form>
      {loading ? <p className="admin-empty">正在加载用户…</p> : !users.length ? <p className="admin-empty">暂无符合条件的用户</p> : <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>昵称</th><th>手机号</th><th>知乎绑定</th><th>演示余额（分）</th><th>宠物</th><th>主人订单 / 服务订单</th><th>操作</th></tr></thead><tbody>{users.map((user) => <tr key={user.id}><td>{user.displayName}</td><td>{user.phone || "未绑定"}</td><td>{user.oauthIdentities.filter((identity) => identity.provider === "ZHIHU").map((identity) => identity.displayName || "已绑定").join("、") || "未绑定"}</td><td>{user.walletCents}</td><td>{user._count.pets}</td><td>{user._count.ownedOrdersV13} / {user._count.sitterOrdersV13}</td><td><button className="admin-button" disabled={busy} onClick={() => { setSelected(user); setUnlink(""); setError(""); setNotice(""); }}>管理账号</button></td></tr>)}</tbody></table></div>}
      <div className="admin-actions admin-record-pagination"><button className="admin-button" disabled={page === 1 || loading} onClick={() => setPage(page - 1)}>上一页</button><span>第 {page} 页</span><button className="admin-button" disabled={page * 20 >= total || loading} onClick={() => setPage(page + 1)}>下一页</button></div>
    </section>
    {selected && <section className="admin-panel"><div className="admin-panel-heading"><h2>{selected.displayName} · 账号设置</h2><button className="admin-button" disabled={busy} onClick={() => setSelected(null)}>关闭</button></div><form key={selected.id} className="admin-form" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}><fieldset disabled={busy} className="admin-record-fields"><label className="admin-field">昵称<input name="displayName" required maxLength={80} defaultValue={selected.displayName} /></label><label className="admin-field">演示余额增减（整数分，负数为扣减）<input name="delta" type="number" step="1" placeholder="不调整请留空" /></label></fieldset><p className="admin-muted">当前演示余额 {selected.walletCents} 分 · SIMULATED</p><div className="admin-section"><h3>绑定账号</h3>{selected.oauthIdentities.length ? selected.oauthIdentities.map((identity) => <label className="admin-record-check" key={identity.id}><input type="radio" name="unlink" disabled={busy} checked={unlink === identity.id} onChange={() => setUnlink(identity.id)} />解绑 {identity.provider === "ZHIHU" ? "知乎" : identity.provider} · {identity.displayName || "未设置昵称"}</label>) : <p className="admin-muted">暂无第三方绑定</p>}{unlink && <button className="admin-button" type="button" disabled={busy} onClick={() => setUnlink("")}>保留绑定</button>}</div><div className="admin-actions"><button className="admin-button primary" disabled={busy}>{busy ? "正在保存" : "保存账号设置"}</button></div></form></section>}
  </>;
}
