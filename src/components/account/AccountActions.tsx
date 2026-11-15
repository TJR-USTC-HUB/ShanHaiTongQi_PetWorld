"use client";

import { useEffect, useState } from "react";
import { Button, StatusCard } from "@/components/ui";
import { loginHref } from "@/lib/auth-navigation";

export function AccountActions({ hasProviderProfile }: { hasProviderProfile: boolean }) {
  const [interactiveReady, setInteractiveReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setInteractiveReady(true); }, []);

  const request = async (path: string, body?: unknown) => {
    const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.status === 401) {
      window.location.replace(loginHref("/me"));
      throw new Error("登录已失效，请重新登录");
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message ?? "操作没有完成，请重试");
    return result.data;
  };

  const switchMode = async (mode: "owner" | "sitter") => {
    if (!interactiveReady || busy) return;
    setBusy(true); setError("");
    try {
      const result = await request("/api/auth/view-mode", { mode });
      window.location.assign(result.registrationRequired ? "/sitter/me" : mode === "owner" ? "/assistant" : "/sitter/tasks");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "暂时无法切换身份，请重试"); }
    finally { setBusy(false); }
  };

  const logout = async () => {
    if (!interactiveReady || busy) return;
    setBusy(true); setError("");
    try {
      await request("/api/auth/logout");
      // The cookie has been revoked by a route handler. A full navigation also
      // drops protected RSC entries cached before logout and avoids racing a
      // refresh of /me against a pending client navigation.
      window.location.replace("/login");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "退出没有完成，请重试"); }
    finally { setBusy(false); }
  };

  return <div className="form-stack" aria-busy={!interactiveReady || busy}>
    <Button variant="secondary" disabled={!interactiveReady || busy} onClick={() => void switchMode("owner")}>进入主人对话</Button>
    <Button variant="secondary" disabled={!interactiveReady || busy} onClick={() => void switchMode("sitter")}>{hasProviderProfile ? "进入宠托师工作台" : "申请成为宠托师"}</Button>
    <Button variant="ghost" disabled={!interactiveReady || busy} onClick={() => void logout()}>退出登录</Button>
    {error && <StatusCard type="error" title="操作未完成" description={error} />}
  </div>;
}
