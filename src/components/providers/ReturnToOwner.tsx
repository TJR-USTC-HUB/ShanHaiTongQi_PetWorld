"use client";
import { useState } from "react";

export function ReturnToOwner() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function returnToOwner() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/view-mode", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "owner" }) });
      if (!response.ok) throw new Error("返回没有完成，请重试");
      sessionStorage.removeItem("petworld_sitter_registration");
      window.location.assign("/mobile");
    } catch (cause) { setBusy(false); setError(cause instanceof Error ? cause.message : "返回没有完成，请重试"); }
  }
  return <><button type="button" className="text-link provider-back-link" disabled={busy} onClick={() => { void returnToOwner(); }}>← 返回主人端</button>{error && <p role="alert">{error}</p>}</>;
}
