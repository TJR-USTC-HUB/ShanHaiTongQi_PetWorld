"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, ErrorState, Input, LoadingState, StatusCard } from "@/components/ui";

type Profile = { personality?: unknown; diet?: unknown; careNotes?: unknown; bio?: unknown };
type PublicPrefs = { isPublic?: unknown; showBio?: unknown; showBirthApprox?: unknown; showPersonality?: unknown; showDiet?: unknown; showCareNotes?: unknown };

const text = (value: unknown) => typeof value === "string" ? value : "";
const checked = (value: unknown) => value === true;

export function ProfileEditor({ id }: { id: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [species, setSpecies] = useState("");
  const [birthApprox, setBirthApprox] = useState("");
  const [personality, setPersonality] = useState("");
  const [diet, setDiet] = useState("");
  const [careNotes, setCareNotes] = useState("");
  const [bio, setBio] = useState("");
  const [publicPrefs, setPublicPrefs] = useState({ isPublic: false, showBio: false, showBirthApprox: false, showPersonality: false, showDiet: false, showCareNotes: false });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState(""); const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/pets/${id}/profile`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "档案加载失败");
      if (cancelled) return;
      const pet = body.data.pet as { name: string; species: string; birthApprox?: string | null; profile?: Profile; publicPrefs?: PublicPrefs };
      const profile = pet.profile ?? {};
      const prefs = pet.publicPrefs ?? {};
      setName(pet.name); setSpecies(pet.species); setBirthApprox(pet.birthApprox ?? "");
      setPersonality(text(profile.personality)); setDiet(text(profile.diet)); setCareNotes(text(profile.careNotes)); setBio(text(profile.bio));
      setPublicPrefs({ isPublic: checked(prefs.isPublic), showBio: checked(prefs.showBio), showBirthApprox: checked(prefs.showBirthApprox), showPersonality: checked(prefs.showPersonality), showDiet: checked(prefs.showDiet), showCareNotes: checked(prefs.showCareNotes) });
      setStatus("ready");
    }).catch((error: unknown) => { if (!cancelled) { setStatus("error"); setMessage(error instanceof Error ? error.message : "档案加载失败"); } });
    return () => { cancelled = true; };
  }, [id]);

  async function save(event: React.FormEvent) {
    event.preventDefault(); setSaving(true); setMessage(""); setSaveError(false);
    try {
      const response = await fetch(`/api/pets/${id}/profile`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ personality, diet, careNotes, bio, publicPrefs }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "保存失败");
      setMessage("已保存，重新进入仍会保留这些内容。");
      router.refresh();
    } catch (error) { setSaveError(true); setMessage(error instanceof Error ? error.message : "保存失败"); }
    finally { setSaving(false); }
  }

  function toggle(key: keyof typeof publicPrefs) { setPublicPrefs((current) => ({ ...current, [key]: !current[key] })); }
  if (status === "loading") return <LoadingState title="正在打开宠物档案" />;
  if (status === "error") return <ErrorState title={message || "档案暂时打不开"} />;
  return <form className="stack" onSubmit={save}>
    <Card><div className="form-stack"><label className="form-label">名字<Input value={name} readOnly aria-readonly="true" /></label><label className="form-label">种类<Input value={species} readOnly aria-readonly="true" /></label><label className="form-label">大致年龄<Input value={birthApprox} readOnly aria-readonly="true" /></label><label className="form-label">公开简介<Input value={bio} onChange={(event) => setBio(event.target.value)} maxLength={1000} placeholder="可选" /></label><label className="form-label">性格<Input value={personality} onChange={(event) => setPersonality(event.target.value)} maxLength={1000} placeholder="可选" /></label><label className="form-label">饮食<Input value={diet} onChange={(event) => setDiet(event.target.value)} maxLength={1000} placeholder="可选" /></label><label className="form-label">照护须知<Input value={careNotes} onChange={(event) => setCareNotes(event.target.value)} maxLength={1000} placeholder="可选" /></label></div></Card>
    <Card><div className="section-heading"><h2>公开设置</h2><span className="tag tag-soft">可随时撤回</span></div><p className="muted">公开链接只展示你勾选的内容，不会展示地址、电话或完整档案。</p><div className="form-stack" style={{ marginTop: 12 }}><label className="form-label"><span><input type="checkbox" checked={publicPrefs.isPublic} onChange={() => toggle("isPublic")} /> 开启公开链接</span></label><label className="form-label"><span><input type="checkbox" checked={publicPrefs.showBio} onChange={() => toggle("showBio")} /> 公开简介</span></label><label className="form-label"><span><input type="checkbox" checked={publicPrefs.showBirthApprox} onChange={() => toggle("showBirthApprox")} /> 公开大致年龄</span></label><label className="form-label"><span><input type="checkbox" checked={publicPrefs.showPersonality} onChange={() => toggle("showPersonality")} /> 公开性格</span></label><label className="form-label"><span><input type="checkbox" checked={publicPrefs.showDiet} onChange={() => toggle("showDiet")} /> 公开饮食</span></label><label className="form-label"><span><input type="checkbox" checked={publicPrefs.showCareNotes} onChange={() => toggle("showCareNotes")} /> 公开照护须知</span></label></div></Card>
    {message && <StatusCard type={saveError ? "error" : "success"} title={saveError ? "保存没有完成" : "保存成功"} description={message} />}
    <Button type="submit" disabled={saving}>{saving ? "正在保存" : "保存档案"}</Button>
  </form>;
}
