"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button, Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";
import { CURRENT_LOCATION_DETAIL, type ServiceAddressView } from "@/lib/contracts/service-address";
import { nearestPlace, regionCountries, regionProvinces } from "@/lib/regions";

/** 地址：国家 → 省 → 市 → 区。中国用下拉（北京有区列表），其他国家填写；经纬度来自手机定位（可选）。 */
type Form = { label: "家" | "公司" | "其他"; country: string; province: string; city: string; cityText: string; district: string; detail: string; isDefault: boolean; latitude?: number; longitude?: number };
const OTHER_CITY = "其他城市（手动填写）";
const blank: Form = { label: "家", country: "中国", province: "北京市", city: "北京市", cityText: "", district: "海淀区", detail: "", isDefault: false };
const countryNames = [...regionCountries].sort((a, b) => (a.name === "中国" ? -1 : b.name === "中国" ? 1 : 0)).map((item) => item.name);
const provinceOf = (name: string) => regionProvinces.find((item) => item.n === name);
const cityList = (province: string) => provinceOf(province)?.cities ?? [];
const districtList = (province: string, city: string) => cityList(province).find((item) => item.n === city)?.districts?.map((item) => item.n) ?? [];
/** 表单 → 提交给接口的地址 */
function payload(form: Form) {
  const city = form.country === "中国" && form.city === OTHER_CITY ? form.cityText.trim() : form.city.trim();
  return { label: form.label, country: form.country, ...(form.province.trim() ? { province: form.province.trim() } : {}), city, district: form.district.trim() || city, detail: form.detail, isDefault: form.isDefault,
    ...(form.latitude !== undefined && form.longitude !== undefined ? { latitude: form.latitude, longitude: form.longitude, locationSource: "DEVICE" as const } : {}) };
}

async function responseData(response: Response) {
  const body = await response.json().catch(() => null) as { data?: unknown; error?: { message?: string } } | null;
  if (!response.ok) throw new Error(body?.error?.message ?? "地址操作没有完成，请重试");
  return body?.data as Record<string, unknown> | undefined;
}

export function AddressBook({ conversationId }: { conversationId?: string }) {
  const [addresses, setAddresses] = useState<ServiceAddressView[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const data = await responseData(await fetch("/api/addresses", { cache: "no-store" }));
    setAddresses(Array.isArray(data?.addresses) ? data.addresses as ServiceAddressView[] : []);
    setStatus("ready");
  }, []);
  useEffect(() => { void load().catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : "地址簿暂时打不开"); setStatus("error"); }); }, [load]);

  const openNew = () => { setEditingId(null); setForm({ ...blank, isDefault: addresses.length === 0 }); setShowForm(true); setError(""); setNotice(""); };
  const openEdit = (address: ServiceAddressView) => { const known = address.country === "中国" && cityList(address.province ?? "").some((item) => item.n === address.city); setEditingId(address.id); setForm({ label: address.label, country: address.country, province: address.province ?? "", city: address.country === "中国" && !known ? OTHER_CITY : address.city, cityText: known || address.country !== "中国" ? "" : address.city, district: address.district, detail: address.detail, isDefault: address.isDefault }); setShowForm(true); setError(""); setNotice(""); };
  const save = async () => {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const path = editingId ? `/api/addresses/${encodeURIComponent(editingId)}` : "/api/addresses";
      await responseData(await fetch(path, { method: editingId ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload(form)) }));
      await load(); setShowForm(false); setNotice(editingId ? "地址已更新；已有订单仍保留选用时的地址" : "地址已保存，可以在本次服务中选用");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "地址没有保存"); }
    finally { setBusy(false); }
  };
  const choose = async (address: ServiceAddressView) => {
    if (!conversationId || busy) return;
    setBusy(true); setError("");
    try {
      await responseData(await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ addressId: address.id }) }));
      window.location.assign(`/assistant?conversationId=${encodeURIComponent(conversationId)}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "服务地址没有选中"); setBusy(false); }
  };
  // 浏览器定位只用来判断所在区；坐标不保存、不发给模型。手机上需要 HTTPS，电脑用 localhost 打开即可。
  const useCurrentLocation = () => {
    if (busy) return;
    if (!window.isSecureContext) { setError("当前是 http 局域网地址，浏览器不允许定位（不是权限没开，授权框也不会弹）。请用手机 Chrome 打开 chrome://flags，把本页地址加入“Insecure origins treated as secure”并重启，或改用 HTTPS；也可以先手动新增地址。"); return; }
    if (!navigator.geolocation) { setError("当前浏览器不支持定位，请手动新增地址"); return; }
    setBusy(true); setError(""); setNotice("");
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        const latitude = Number(position.coords.latitude.toFixed(5)); const longitude = Number(position.coords.longitude.toFixed(5));
        const place = nearestPlace(latitude, longitude);
        if (!place) throw new Error("没有取得有效的定位，请手动选择地区");
        if (place.precision === "COUNTRY") {
          // 附近没有已收录的城市：保留坐标，让用户确认国家和城市后保存
          setEditingId(null); setForm({ ...blank, country: place.country, province: "", city: "", district: "", isDefault: addresses.length === 0, latitude, longitude }); setShowForm(true);
          setError(`定位在「${place.country}」附近，但没有收录具体城市。已取得坐标，请在下方确认国家并填写城市后保存。`);
          return;
        }
        const district = place.district ?? place.city ?? "";
        const existing = addresses.find((item) => item.detail === CURRENT_LOCATION_DETAIL && item.city === place.city && item.district === district && item.locationSource === "DEVICE");
        const saved = existing ?? (await responseData(await fetch("/api/addresses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "其他", country: place.country, province: place.province, city: place.city, district, detail: CURRENT_LOCATION_DETAIL, isDefault: false, latitude, longitude, locationSource: "DEVICE" }) })))?.address as ServiceAddressView;
        if (conversationId) {
          await responseData(await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ addressId: saved.id }) }));
          window.location.assign(`/assistant?conversationId=${encodeURIComponent(conversationId)}`);
          return;
        }
        await load(); setNotice(`已根据当前位置保存为“${place.city ?? place.country}${district !== place.city ? district : ""}”地址（坐标只保存在这条地址里，用于匹配附近的宠托师）`);
      } catch (reason) { setError(reason instanceof Error ? reason.message : "定位地址没有保存"); }
      finally { setBusy(false); }
    }, (failure) => {
      setBusy(false);
      setError(failure.code === failure.PERMISSION_DENIED ? "没有获得定位权限，请在浏览器里允许定位，或手动新增地址" : "没有取得定位（手机需 HTTPS，电脑请用 localhost 打开），请手动新增地址");
    }, { enableHighAccuracy: false, timeout: 8_000, maximumAge: 60_000 });
  };
  const makeDefault = async (address: ServiceAddressView) => {
    if (busy || address.isDefault) return;
    setBusy(true); setError("");
    try {
      await responseData(await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ isDefault: true }) }));
      await load(); setNotice("默认地址已更新");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "默认地址没有更新"); }
    finally { setBusy(false); }
  };
  const remove = async (address: ServiceAddressView) => {
    if (busy || !window.confirm(`删除“${address.label}”地址？已创建的订单地址不会改变。`)) return;
    setBusy(true); setError("");
    try {
      await responseData(await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, { method: "DELETE" }));
      await load(); setNotice("地址已删除；已有订单仍保留选用时的地址");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "地址没有删除"); }
    finally { setBusy(false); }
  };

  if (status === "loading") return <LoadingState title="正在打开服务地址" />;
  if (status === "error") return <ErrorState title={error || "地址簿暂时打不开"} />;
  return <div className="stack address-book">
    <Card><div className="section-heading"><h2>{conversationId ? "选择本次服务地址" : "我的服务地址"}</h2><div className="quick-actions"><Button variant="secondary" onClick={useCurrentLocation} disabled={busy}>使用当前位置</Button><Button variant="secondary" onClick={openNew} disabled={busy}>新增地址</Button></div></div><p className="muted">支持全国和全球各地：选择国家、省、市、区后保存。“使用当前位置”会保存坐标（只在这条地址里，用于匹配附近的宠托师）；没有坐标时按所选地区的中心点估算距离。</p></Card>
    {error && <StatusCard type="error" title="操作没有完成" description={error} />}{notice && <StatusCard type="success" title={notice} />}
    {showForm && <Card><h2>{editingId ? "编辑地址" : "新增地址"}</h2><div className="form-stack address-form">
      <fieldset><legend>地址标签</legend><div className="address-labels">{(["家", "公司", "其他"] as const).map((label) => <label key={label}><input type="radio" name="address-label" checked={form.label === label} onChange={() => setForm((current) => ({ ...current, label }))} /> {label}</label>)}</div></fieldset>
      <label>国家或地区<select className="ui-input" aria-label="国家或地区" value={form.country} onChange={(event) => { const country = event.target.value; setForm((current) => country === "中国" ? { ...current, country, province: "北京市", city: "北京市", cityText: "", district: "海淀区" } : { ...current, country, province: "", city: "", cityText: "", district: "" }); }}>{countryNames.map((name) => <option key={name}>{name}</option>)}</select></label>
      {form.country === "中国" ? <>
        <label>省份<select className="ui-input" aria-label="省份" value={form.province} onChange={(event) => { const province = event.target.value; const first = cityList(province)[0]?.n ?? OTHER_CITY; setForm((current) => ({ ...current, province, city: first, cityText: "", district: districtList(province, first)[0] ?? "" })); }}>{regionProvinces.map((item) => <option key={item.n}>{item.n}</option>)}</select></label>
        <label>城市<select className="ui-input" aria-label="城市" value={form.city} onChange={(event) => { const city = event.target.value; setForm((current) => ({ ...current, city, cityText: "", district: districtList(current.province, city)[0] ?? "" })); }}>{cityList(form.province).map((item) => <option key={item.n}>{item.n}</option>)}<option>{OTHER_CITY}</option></select></label>
        {form.city === OTHER_CITY && <label>城市名称<input className="ui-input" aria-label="城市名称" value={form.cityText} onChange={(event) => setForm((current) => ({ ...current, cityText: event.target.value }))} placeholder="例如 大理白族自治州" /></label>}
        {form.city !== OTHER_CITY && districtList(form.province, form.city).length > 0
          ? <label>服务区域<select className="ui-input" aria-label="服务区域" value={form.district} onChange={(event) => setForm((current) => ({ ...current, district: event.target.value }))}>{districtList(form.province, form.city).map((name) => <option key={name}>{name}</option>)}</select></label>
          : <label>区/县（可选）<input className="ui-input" aria-label="区或县" value={form.district} onChange={(event) => setForm((current) => ({ ...current, district: event.target.value }))} placeholder="不填则按城市" /></label>}
      </> : <>
        <label>州/省（可选）<input className="ui-input" aria-label="州或省" value={form.province} onChange={(event) => setForm((current) => ({ ...current, province: event.target.value }))} /></label>
        <label>城市<input className="ui-input" aria-label="城市" value={form.city} onChange={(event) => setForm((current) => ({ ...current, city: event.target.value }))} /></label>
        <label>区/街区（可选）<input className="ui-input" aria-label="区或街区" value={form.district} onChange={(event) => setForm((current) => ({ ...current, district: event.target.value }))} placeholder="不填则按城市" /></label>
      </>}
      <label>详细地址<textarea className="ui-input" rows={3} maxLength={160} value={form.detail} onChange={(event) => setForm((current) => ({ ...current, detail: event.target.value }))} placeholder="街道、楼栋、单元、门牌号" /></label>
      <label><input type="checkbox" checked={form.isDefault} onChange={(event) => setForm((current) => ({ ...current, isDefault: event.target.checked }))} /> 设为默认地址</label>
      <div className="quick-actions"><Button onClick={() => void save()} disabled={busy || form.detail.trim().length < 5 || !payload(form).city}>{busy ? "正在保存" : "保存地址"}</Button><Button variant="secondary" onClick={() => setShowForm(false)} disabled={busy}>取消</Button></div>
    </div></Card>}
    {addresses.map((address) => <Card key={address.id}><div className="section-heading"><h2>{address.label} {address.isDefault && <span className="tag tag-soft">默认</span>}</h2>{address.lastUsedAt && <span className="muted">最近使用</span>}</div><p>{address.country !== "中国" ? `${address.country} ` : ""}{address.city}{address.district !== address.city ? address.district : ""}{address.detail}</p><div className="quick-actions">{conversationId && <Button onClick={() => void choose(address)} disabled={busy}>{busy ? "正在选择" : "使用此地址"}</Button>}<Button variant="secondary" onClick={() => openEdit(address)} disabled={busy}>编辑</Button>{!address.isDefault && <Button variant="secondary" onClick={() => void makeDefault(address)} disabled={busy}>设为默认</Button>}<Button variant="secondary" onClick={() => void remove(address)} disabled={busy}>删除</Button></div></Card>)}
    {!addresses.length && <Card><p>还没有保存的地址。</p><Button onClick={openNew}>添加第一个地址</Button></Card>}
    <Link className="text-link" href={conversationId ? `/assistant?conversationId=${encodeURIComponent(conversationId)}` : "/me"}>← 返回{conversationId ? "对话" : "我的"}</Link>
  </div>;
}
