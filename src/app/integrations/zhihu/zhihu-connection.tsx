"use client";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, StatusCard } from "@/components/ui";

type Connection = { enabled: boolean; apiConfigured: boolean; connected: boolean; expiresAt: string | null };
type Item = { Title?: string; Fullname?: string; Summary?: string; Headline?: string; UrlToken?: number | string };
const labels = { contents: "我的创作", followees: "我的关注", favlists: "我的收藏夹", collections: "近期收藏" };
export default function ZhihuConnection() {
  const [status, setStatus] = useState<Connection | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, Item[]>>({});
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/zhihu/connection", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || "无法读取连接状态");
      setStatus(body.data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "读取失败"); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  async function read(resource: string, token?: number | string) {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/auth/zhihu/data/${resource}${token ? `?favlistUrlToken=${encodeURIComponent(token)}` : ""}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || "读取未完成");
      setResults((previous) => ({ ...previous, [resource]: body.data.Data.Items || [] }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "读取失败"); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/zhihu/connection", { method: "DELETE" });
      if (!response.ok) throw new Error("断开连接未完成，请重试");
      setResults({}); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "断开连接失败"); }
    finally { setBusy(false); }
  }
  return <main className="auth-page"><Card className="auth-card">
    {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
    <a href="/mobile/me">← 返回手机端</a>
    <div className="brand-mark">山海同栖 · 知乎连接</div><h1>连接你的知乎资料</h1>
    <p>授权后按需读取自己的公开创作、关注与收藏。资料不会自动加入宠物档案，也不会分享给服务方。</p>
    {error && <StatusCard type="error" title="本次操作未完成" description={error} />}
    {!status ? <p role="status">正在读取连接状态…</p> : <>
      <StatusCard type={status.connected ? "success" : "empty"} title={status.connected ? "当前会话已连接" : "尚未连接知乎"} description={status.connected ? "授权仅保存在服务进程内存中；服务重启、登录变化或授权过期后需要重新连接。" : status.enabled ? "点击后前往知乎；最终授权需要你本人确认。" : "应用凭证或已登记的公网 HTTPS 回调尚未就绪，暂不能发起真实授权。"} />
      {!status.connected ? <Button disabled={!status.enabled || !status.apiConfigured || busy} onClick={() => { window.location.href = "/api/auth/zhihu/start?mode=connect"; }}>前往知乎授权</Button> : <Button variant="secondary" disabled={busy} onClick={() => { void disconnect(); }}>断开当前连接</Button>}
      {status.connected && <section className="form-stack" style={{ marginTop: 24 }}>
        <h2>按需读取，一次一条</h2>
        {Object.entries(labels).map(([resource, title]) => <div key={resource}>
          <Button variant="secondary" disabled={busy} onClick={() => { void read(resource); }}>{title}</Button>
          {results[resource] && (results[resource].length ? results[resource].map((item, index) => <div key={index} style={{ padding: "12px 0" }}>
            <strong>{item.Title || item.Fullname || "公开内容"}</strong><p style={{ overflowWrap: "anywhere" }}>{item.Summary || item.Headline || "暂无摘要"}</p>
            {resource === "favlists" && item.UrlToken && <Button disabled={busy} variant="secondary" onClick={() => { void read("favlist_contents", item.UrlToken); }}>查看这份收藏夹的一条内容</Button>}
          </div>) : <p>读取成功，当前没有公开记录。</p>)}
        </div>)}
        {results.favlist_contents && <div><h3>收藏夹内容</h3>{results.favlist_contents.length ? results.favlist_contents.map((item, index) => <p key={index}>{item.Title || item.Summary || "公开收藏内容"}</p>) : <p>读取成功，收藏夹为空。</p>}</div>}
      </section>}
    </>}
    <p style={{ marginTop: 20 }}>本页只管理山海同栖中的连接。需要撤销应用授权时，请到知乎账号的授权管理中操作。</p>
  </Card></main>;
}
