"use client";
import { useEffect, useState } from "react";
import { Button, Card, Input, StatusCard } from "@/components/ui";
import { safeLoginReturn } from "@/lib/auth-navigation";
export default function LoginPage() {
  const [phone, setPhone] = useState(""); const [code, setCode] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [wechatIntent, setWechatIntent] = useState<{ id: string; status: string; launchUrl: string; demoMode: boolean; idempotencyKey: string } | null>(null);
  const [wechatStatus, setWechatStatus] = useState("");
  const finishLogin = () => { window.location.replace(safeLoginReturn(new URLSearchParams(window.location.search).get("next"), "/assistant")); };
  async function submit(path: string, body: unknown) { setBusy(true); setError(""); try { const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const result = await response.json(); if (!response.ok) throw new Error(result.error?.message ?? "登录失败"); finishLogin(); } catch (e) { setError(e instanceof Error ? e.message : "登录失败"); } finally { setBusy(false); } }
  async function startWechat() {
    setBusy(true); setError(""); setWechatStatus("");
    try {
      const response = await fetch("/api/auth/wechat/intents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ returnRouteKey: "login_complete" }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error?.message ?? "微信登录暂不可用");
      const data = result.data as { intentId: string; status: string; launchUrl: string; demoMode: boolean };
      setWechatIntent({ id: data.intentId, status: data.status, launchUrl: data.launchUrl, demoMode: data.demoMode, idempotencyKey: `web-${crypto.randomUUID()}` });
      setWechatStatus(data.demoMode ? "演示授权已准备，请点击下方继续" : "请在小程序中完成授权后返回本页");
    } catch (e) { setError(e instanceof Error ? e.message : "微信登录失败"); } finally { setBusy(false); }
  }
  async function consumeWechat() {
    if (!wechatIntent) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/auth/wechat/intents/${encodeURIComponent(wechatIntent.id)}/consume`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: wechatIntent.idempotencyKey }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error?.message ?? "微信授权未完成");
      finishLogin();
    } catch (e) { setError(e instanceof Error ? e.message : "微信授权未完成"); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!wechatIntent || wechatIntent.demoMode) return;
    let stopped = false;
    const poll = async () => {
      try {
        const response = await fetch(`/api/auth/wechat/intents/${encodeURIComponent(wechatIntent.id)}`, { cache: "no-store" });
        const result = await response.json(); const status = result.data?.status as string | undefined;
        if (!stopped && status) { setWechatIntent((current) => current ? { ...current, status } : current); setWechatStatus(status === "EXPIRED" ? "授权已过期，请重新发起微信登录" : status === "COMPLETED" ? "授权完成，正在进入" : "请在小程序中完成授权后返回本页"); }
      } catch { if (!stopped) setWechatStatus("正在等待微信授权结果"); }
    };
    const timer = window.setInterval(poll, 2000); void poll();
    return () => { stopped = true; window.clearInterval(timer); };
  }, [wechatIntent]);
  return <main className="auth-page"><Card className="auth-card"><div className="brand-mark">山海同栖 · PET WORLD</div><h1>让每只宠物成为自己世界的主角</h1><p>用对话整理需求，逐项确认照护方案和服务进度。</p>{error && <StatusCard type="error" title="登录没有完成" description={error} />}<div className="form-stack login-form"><label className="form-label">手机号<Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="输入手机号" inputMode="tel" autoComplete="tel" /></label><label className="form-label">验证码<Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="演示验证码 246810" inputMode="numeric" autoComplete="one-time-code" /></label><Button disabled={busy || !phone || !code} onClick={() => submit("/api/auth/login", { phone, code })}>{busy ? "正在进入" : "进入山海同栖"}</Button></div><div className="divider">微信手机号登录</div><p className="muted">请在小程序中完成授权后返回本页。</p><Button variant="secondary" disabled={busy} onClick={startWechat}>{busy ? "正在准备授权" : "微信手机号登录"}</Button>{wechatIntent && <div className="form-stack"><p className="muted" role="status">{wechatStatus}</p>{wechatIntent.demoMode && <p className="muted">演示模式：未连接真实微信服务，未发生真实授权和扣款</p>}{!wechatIntent.demoMode && <a href={wechatIntent.launchUrl} target="_blank" rel="noreferrer">打开微信授权</a>}<Button disabled={busy || wechatIntent.status === "EXPIRED"} onClick={consumeWechat}>{busy ? "正在确认" : "继续完成授权"}</Button></div>}<div className="demo-login"><div className="divider">受控演示身份</div><p className="muted">演示身份只在受控环境开启；模型模式以草稿标记为准。</p><div className="demo-grid">{["A", "B", "C", "ADMIN"].map((key) => <Button key={key} variant="secondary" disabled={busy} onClick={() => submit("/api/auth/demo", { demoKey: key })}>进入 {key}</Button>)}</div></div></Card></main>;
}
