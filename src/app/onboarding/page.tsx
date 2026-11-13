"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Input, StatusCard } from "@/components/ui";
export default function OnboardingPage() {
  const router = useRouter(); const [name, setName] = useState(""); const [species, setSpecies] = useState("猫"); const [age, setAge] = useState(""); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) { e.preventDefault(); setBusy(true); setError(""); try { const response = await fetch("/api/pets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, species, birthApprox: age }) }); const result = await response.json(); if (!response.ok) throw new Error(result.error?.message ?? "保存失败"); router.push(`/pet/${result.data.pet.id}`); } catch (err) { setError(err instanceof Error ? err.message : "保存失败"); } finally { setBusy(false); } }
  return <main className="auth-page"><Card className="auth-card"><div className="brand-mark">第一步 · 建立生活空间</div><h1>先认识一下它</h1><p>名字、种类和大致年龄就够了，其他内容可以以后慢慢补充。</p>{error && <StatusCard type="error" title="还没保存成功" description={error} />}<form className="form-stack" onSubmit={submit}><label className="form-label">它的名字<Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：奶糖" /></label><label className="form-label">它是什么动物<Input required value={species} onChange={(e) => setSpecies(e.target.value)} placeholder="例如：猫" /></label><label className="form-label">大致年龄<Input value={age} onChange={(e) => setAge(e.target.value)} placeholder="例如：3 岁（可选）" /></label><Button type="submit" disabled={busy || !name || !species}>{busy ? "正在保存" : "完成建档"}</Button></form></Card></main>;
}
