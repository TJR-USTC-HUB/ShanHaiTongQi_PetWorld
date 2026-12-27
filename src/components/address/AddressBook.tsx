"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { ErrorState, LoadingState } from "@/components/ui";
import { CURRENT_LOCATION_DETAIL, type ServiceAddressView } from "@/lib/contracts/service-address";
import { regionCountries, regionProvinces } from "@/lib/regions";

type Form = {
  label: string;
  country: string;
  province: string;
  city: string;
  cityText: string;
  district: string;
  detail: string;
  isDefault: boolean;
};

const OTHER_CITY = "其他城市（手动填写）";
const PRESET_LABELS = ["家", "公司", "其他"] as const;

const blank: Form = {
  label: "家",
  country: "中国",
  province: "北京市",
  city: "北京市",
  cityText: "",
  district: "海淀区",
  detail: "",
  isDefault: false,
};

const countryNames = [...regionCountries]
  .sort((a, b) => (a.name === "中国" ? -1 : b.name === "中国" ? 1 : 0))
  .map((item) => item.name);
const provinceOf = (name: string) => regionProvinces.find((item) => item.n === name);
const cityList = (province: string) => provinceOf(province)?.cities ?? [];
const districtList = (province: string, city: string) =>
  cityList(province).find((item) => item.n === city)?.districts?.map((item) => item.n) ?? [];

function payload(form: Form) {
  const city = form.country === "中国" && form.city === OTHER_CITY ? form.cityText.trim() : form.city.trim();
  return {
    label: form.label.trim(),
    country: form.country,
    ...(form.province.trim() ? { province: form.province.trim() } : {}),
    city: city || form.province.trim() || "北京市",
    district: form.district.trim() || city || "海淀区",
    detail: form.detail.trim() || CURRENT_LOCATION_DETAIL,
    isDefault: form.isDefault,
  };
}

async function responseData(response: Response) {
  const body = (await response.json().catch(() => null)) as { data?: unknown; error?: { message?: string } } | null;
  if (!response.ok) throw new Error(body?.error?.message ?? "地址操作没有完成，请重试");
  return body?.data as Record<string, unknown> | undefined;
}

export function AddressBook({ conversationId, backHref = "/mobile/me" }: { conversationId?: string; backHref?: string }) {
  const [addresses, setAddresses] = useState<ServiceAddressView[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [customLabel, setCustomLabel] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const data = await responseData(await fetch("/api/addresses", { cache: "no-store" }));
    const list = Array.isArray(data?.addresses) ? (data.addresses as ServiceAddressView[]) : [];
    setAddresses(list);
    setStatus("ready");
    if (list.length === 0) setShowForm(true);
  }, []);

  useEffect(() => {
    void load().catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "地址簿暂时打不开");
      setStatus("error");
    });
  }, [load]);

  const openNew = () => {
    setEditingId(null);
    setForm({ ...blank, isDefault: addresses.length === 0 });
    setCustomLabel(false);
    setShowForm(true);
    setError("");
    setNotice("");
  };

  const openEdit = (address: ServiceAddressView) => {
    const known = address.country === "中国" && cityList(address.province ?? "").some((item) => item.n === address.city);
    const isPreset = (PRESET_LABELS as readonly string[]).includes(address.label);
    setEditingId(address.id);
    setCustomLabel(!isPreset);
    setForm({
      label: address.label,
      country: address.country,
      province: address.province ?? "",
      city: address.country === "中国" && !known ? OTHER_CITY : address.city,
      cityText: known || address.country !== "中国" ? "" : address.city,
      district: address.district,
      detail: address.detail,
      isDefault: address.isDefault,
    });
    setShowForm(true);
    setError("");
    setNotice("");
  };

  const save = async () => {
    if (busy) return;
    const nextErrors: Partial<Record<keyof Form, string>> = {};
    if (!form.label.trim()) nextErrors.label = "【空】请填写地址标签";
    else if (form.label.trim().length > 12) nextErrors.label = "【格式】标签最多 12 字";
    if (form.country === "中国") {
      if (!form.province.trim()) nextErrors.province = "【空】请选择省份";
      if (!form.city.trim()) nextErrors.city = "【空】请选择城市";
      if (form.city === OTHER_CITY && !form.cityText.trim()) nextErrors.cityText = "【空】请填写城市名称";
    } else if (!form.city.trim()) {
      nextErrors.city = "【空】请填写城市";
    }
    if (!form.detail.trim()) nextErrors.detail = "【空】请填写详细地址（街道、楼栋、门牌）";
    else if (form.detail.trim().length < 5) nextErrors.detail = "【格式】详细地址至少 5 个字";
    if (Object.keys(nextErrors).length) {
      setFieldErrors(nextErrors);
      setError(`请处理标红项：${Object.values(nextErrors).join("；")}`);
      return;
    }
    setBusy(true);
    setError("");
    setFieldErrors({});
    setNotice("");
    try {
      const path = editingId ? `/api/addresses/${encodeURIComponent(editingId)}` : "/api/addresses";
      const data = await responseData(
        await fetch(path, {
          method: editingId ? "PATCH" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload(form)),
        }),
      );
      const saved = data?.address as ServiceAddressView | undefined;
      if (conversationId && saved?.id) {
        await responseData(
          await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ addressId: saved.id }),
          }),
        );
        window.location.assign(backHref);
        return;
      }
      await load();
      setShowForm(false);
      setNotice(editingId ? "地址已更新" : "地址已保存，发需求时可一键选用");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "地址没有保存");
    } finally {
      setBusy(false);
    }
  };

  const choose = async (address: ServiceAddressView) => {
    if (!conversationId || busy) return;
    setBusy(true);
    setError("");
    try {
      await responseData(
        await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ addressId: address.id }),
        }),
      );
      window.location.assign(backHref);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "服务地址没有选中");
      setBusy(false);
    }
  };

  const makeDefault = async (address: ServiceAddressView) => {
    if (busy || address.isDefault) return;
    setBusy(true);
    setError("");
    try {
      await responseData(
        await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isDefault: true }),
        }),
      );
      await load();
      setNotice("已设为默认上门地址");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "默认地址没有更新");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (address: ServiceAddressView) => {
    if (busy || !window.confirm(`删除「${address.label}」地址？已创建的订单地址不会改变。`)) return;
    setBusy(true);
    setError("");
    try {
      await responseData(await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, { method: "DELETE" }));
      await load();
      setNotice("地址已删除");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "地址没有删除");
    } finally {
      setBusy(false);
    }
  };

  if (status === "loading") return <LoadingState title="正在打开服务地址" />;
  if (status === "error") return <ErrorState title={error || "地址簿暂时打不开"} />;

  const cities = cityList(form.province);
  const districts = districtList(form.province, form.city);
  const fieldClass =
    "owner-address-field mt-1.5 h-10 w-full appearance-none rounded-xl border border-[#E8DACB] bg-[#FFFBF5] px-3 text-[13.5px] text-[#3B2B21] outline-none focus:border-[#E8674A]";
  const labelClass = "block text-xs font-semibold text-[#7E6A5D]";
  const inputClass = (key: keyof Form) =>
    `${fieldClass}${fieldErrors[key] ? " border-[#E8674A] ring-1 ring-[#E8674A]/30" : ""}`;
  const fieldHint = (key: keyof Form) =>
    fieldErrors[key] ? <p className="mt-1 text-[11px] leading-snug text-[#B5442E]">{fieldErrors[key]}</p> : null;
  const pawLabel = (text: string) => (
    <span className="owner-address-paw-label">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <ellipse cx="12" cy="15.2" rx="4.2" ry="3.4" />
        <circle cx="7.2" cy="9.2" r="1.85" />
        <circle cx="10.4" cy="7.1" r="1.85" />
        <circle cx="13.6" cy="7.1" r="1.85" />
        <circle cx="16.8" cy="9.2" r="1.85" />
      </svg>
      {text}
    </span>
  );

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-2xl border border-[#F0C8BC] bg-[#FFF2EE] px-3.5 py-2.5 text-xs font-medium text-[#B5442E]" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-2xl border border-[#CFE4CB] bg-[#F1F8EF] px-3.5 py-2.5 text-xs font-medium text-[#3E6C39]" role="status">
          {notice}
        </div>
      )}

      {showForm ? (
        <section className="owner-address-form space-y-3.5">
          <div className="owner-address-form-head">
            <h2 className="owner-address-form-title">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <ellipse cx="12" cy="15.2" rx="4.2" ry="3.4" />
                <circle cx="7.2" cy="9.2" r="1.85" />
                <circle cx="10.4" cy="7.1" r="1.85" />
                <circle cx="13.6" cy="7.1" r="1.85" />
                <circle cx="16.8" cy="9.2" r="1.85" />
              </svg>
              {editingId ? "编辑上门地址" : "新增上门地址"}
            </h2>
            {addresses.length > 0 && (
              <button type="button" onClick={() => setShowForm(false)} className="owner-address-saved-link">
                查看已存地址（{addresses.length}）
                <span aria-hidden="true">›</span>
              </button>
            )}
          </div>

          <div className="owner-address-card overflow-hidden rounded-2xl border border-[#EFE3D5] bg-[#FFFDF9]">
            <div className="border-b border-[#F0E6DA] px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                {pawLabel("国家/地区")}
                <select
                  aria-label="国家/地区"
                  value={form.country}
                  onChange={(e) => setForm((prev) => ({ ...prev, country: e.target.value, province: "", city: "", cityText: "", district: "" }))}
                  className="min-w-0 flex-1 border-0 bg-transparent text-right text-[13.5px] text-[#3B2B21] outline-none"
                >
                  {countryNames.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="border-b border-[#F0E6DA] px-3.5 py-3">
              <div className="mb-2">{pawLabel("所在地区")}</div>
              {form.country === "中国" ? (
                <div className="grid grid-cols-3 gap-2">
                  <label className={labelClass}>
                    省
                    <select
                      aria-label="省 / 直辖市"
                      value={form.province}
                      onChange={(e) => {
                        const nextP = e.target.value;
                        const firstCity = cityList(nextP)[0]?.n ?? "";
                        const firstDist = districtList(nextP, firstCity)[0] ?? "";
                        setForm((prev) => ({ ...prev, province: nextP, city: firstCity, cityText: "", district: firstDist }));
                      }}
                      className={inputClass("province")}
                    >
                      <option value="">请选择</option>
                      {regionProvinces.map((p) => (
                        <option key={p.n} value={p.n}>{p.n}</option>
                      ))}
                    </select>
                    {fieldHint("province")}
                  </label>
                  <label className={labelClass}>
                    市
                    <select
                      aria-label="城市"
                      value={form.city}
                      onChange={(e) => {
                        const nextC = e.target.value;
                        const firstDist = districtList(form.province, nextC)[0] ?? "";
                        setForm((prev) => ({ ...prev, city: nextC, district: firstDist }));
                      }}
                      className={inputClass("city")}
                    >
                      <option value="">请选择</option>
                      {form.city && form.city !== OTHER_CITY && !cities.some((c) => c.n === form.city) && (
                        <option value={form.city}>{form.city}</option>
                      )}
                      {cities.map((c) => (
                        <option key={c.n} value={c.n}>{c.n}</option>
                      ))}
                      <option value={OTHER_CITY}>{OTHER_CITY}</option>
                    </select>
                    {fieldHint("city")}
                  </label>
                  <label className={labelClass}>
                    区
                    {districts.length > 0 ? (
                      <select
                        aria-label="区 / 县"
                        value={form.district}
                        onChange={(e) => setForm((prev) => ({ ...prev, district: e.target.value }))}
                        className={fieldClass}
                      >
                        <option value="">请选择</option>
                        {form.district && !districts.includes(form.district) && (
                          <option value={form.district}>{form.district}</option>
                        )}
                        {districts.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        aria-label="区 / 县"
                        value={form.district}
                        onChange={(e) => setForm((prev) => ({ ...prev, district: e.target.value }))}
                        placeholder="区/县"
                        className={fieldClass}
                      />
                    )}
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <label className={labelClass}>
                    城市
                    <input
                      aria-label="城市"
                      value={form.city}
                      onChange={(e) => setForm((prev) => ({ ...prev, city: e.target.value }))}
                      placeholder="请输入城市"
                      className={inputClass("city")}
                    />
                    {fieldHint("city")}
                  </label>
                  <label className={labelClass}>
                    区 / 街道
                    <input
                      aria-label="区 / 县"
                      value={form.district}
                      onChange={(e) => setForm((prev) => ({ ...prev, district: e.target.value }))}
                      placeholder="区或街道"
                      className={fieldClass}
                    />
                  </label>
                </div>
              )}
              {form.country === "中国" && form.city === OTHER_CITY && (
                <label className={`${labelClass} mt-2 block`}>
                  城市名称
                  <input
                    value={form.cityText}
                    onChange={(e) => setForm((prev) => ({ ...prev, cityText: e.target.value }))}
                    placeholder="如：佛山市"
                    className={inputClass("cityText")}
                  />
                  {fieldHint("cityText")}
                </label>
              )}
            </div>

            <div className="border-b border-[#F0E6DA] px-3.5 py-3">
              <label className="block">
                {pawLabel("详细地址")}
                <textarea
                  value={form.detail}
                  onChange={(e) => setForm((prev) => ({ ...prev, detail: e.target.value }))}
                  rows={3}
                  placeholder="街道、楼栋、门牌号"
                  className={`owner-address-field mt-2 w-full resize-none rounded-xl border bg-[#FFFBF5] px-3 py-2.5 text-[13.5px] leading-relaxed text-[#3B2B21] outline-none focus:border-[#E8674A] ${
                    fieldErrors.detail ? "border-[#E8674A] ring-1 ring-[#E8674A]/30" : "border-[#E8DACB]"
                  }`}
                  aria-label="门牌号 / 详细地址"
                />
                {fieldHint("detail")}
              </label>
            </div>

            <div className="border-b border-[#F0E6DA] px-3.5 py-3">
              <div>{pawLabel("地址标签")}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {PRESET_LABELS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      setCustomLabel(false);
                      setForm((prev) => ({ ...prev, label: tag }));
                    }}
                    className={`owner-address-tag rounded-full border px-4 py-1.5 text-xs font-bold transition ${
                      !customLabel && form.label === tag
                        ? "is-active border-[#E8674A] bg-[#FFF0E8] text-[#C94F35]"
                        : "border-[#E6D9CC] bg-[#FFFDF9] text-[#6E594C]"
                    }`}
                  >
                    {!customLabel && form.label === tag ? "✓ " : ""}
                    {tag}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setCustomLabel(true);
                    setForm((prev) => ({
                      ...prev,
                      label: (PRESET_LABELS as readonly string[]).includes(prev.label) ? "" : prev.label,
                    }));
                  }}
                  className={`owner-address-tag rounded-full border px-4 py-1.5 text-xs font-bold transition ${
                    customLabel
                      ? "is-active border-[#E8674A] bg-[#FFF0E8] text-[#C94F35]"
                      : "border-[#E6D9CC] bg-[#FFFDF9] text-[#6E594C]"
                  }`}
                >
                  自定义
                </button>
              </div>
              {customLabel && (
                <input
                  aria-label="自定义地址标签"
                  value={form.label}
                  onChange={(e) => setForm((prev) => ({ ...prev, label: e.target.value.slice(0, 12) }))}
                  placeholder="如：父母家、出租屋"
                  maxLength={12}
                  className={`${inputClass("label")} mt-2`}
                />
              )}
              {fieldHint("label")}
            </div>

            <label className="owner-address-default flex cursor-pointer items-center justify-between px-3.5 py-3.5">
              <span className="text-[13px] font-semibold text-[#3B2B21]">设为默认上门地址</span>
              <span className={`owner-address-switch${form.isDefault ? " is-on" : ""}`} aria-hidden="true" />
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm((prev) => ({ ...prev, isDefault: e.target.checked }))}
                className="sr-only"
                aria-label="设为默认上门地址"
              />
            </label>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void save()}
            className="owner-address-save w-full rounded-2xl bg-gradient-to-br from-[#F07F5A] to-[#DE5D39] py-3.5 text-[15px] font-bold text-[#FFFDF9] shadow-[0_6px_16px_rgba(222,93,57,0.28)] disabled:opacity-60"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <ellipse cx="12" cy="15.2" rx="4.2" ry="3.4" />
              <circle cx="7.2" cy="9.2" r="1.85" />
              <circle cx="10.4" cy="7.1" r="1.85" />
              <circle cx="13.6" cy="7.1" r="1.85" />
              <circle cx="16.8" cy="9.2" r="1.85" />
            </svg>
            <span>{busy ? "正在保存…" : conversationId ? "保存并用于本次照护" : "保存常用上门地址"}</span>
          </button>
        </section>
      ) : (
        <section className="owner-address-list space-y-3">
          <h2 className="owner-address-form-title">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <ellipse cx="12" cy="15.2" rx="4.2" ry="3.4" />
              <circle cx="7.2" cy="9.2" r="1.85" />
              <circle cx="10.4" cy="7.1" r="1.85" />
              <circle cx="13.6" cy="7.1" r="1.85" />
              <circle cx="16.8" cy="9.2" r="1.85" />
            </svg>
            常用上门地址
          </h2>
          {addresses.map((address) => (
            <article key={address.id} className="owner-address-card rounded-2xl border border-[#EFE3D5] bg-[#FFFDF9] p-3.5 shadow-[0_3px_10px_rgba(59,43,33,0.04)]">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-[#FFF0E8] px-2.5 py-0.5 text-[11px] font-bold text-[#C94F35]">{address.label}</span>
                    {address.isDefault && (
                      <span className="rounded-full bg-[#EAF5E8] px-2 py-0.5 text-[11px] font-bold text-[#467741]">默认</span>
                    )}
                    {address.latitude != null && address.longitude != null && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] text-[#8B7668]">
                        <MapPin className="h-3 w-3 text-[#E8674A]" />已含坐标
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 text-[14.5px] font-bold text-[#3B2B21]">
                    {[address.country !== "中国" ? address.country : "", address.province, address.city !== address.province ? address.city : "", address.district]
                      .filter(Boolean)
                      .join(" ")}
                  </div>
                  <div className="mt-0.5 text-[13px] text-[#6E594C]">{address.detail}</div>
                </div>
                {conversationId && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void choose(address)}
                    className="shrink-0 rounded-full bg-[#E8674A] px-3 py-1.5 text-xs font-bold text-white"
                  >
                    选用
                  </button>
                )}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-dashed border-[#EFE3D5] pt-2.5 text-xs text-[#7E6A5D]">
                <button
                  type="button"
                  disabled={busy || address.isDefault}
                  onClick={() => void makeDefault(address)}
                  className="inline-flex items-center gap-1 font-semibold hover:text-[#C94F35] disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{address.isDefault ? "默认地址" : "设为默认"}</span>
                </button>
                <div className="flex items-center gap-3">
                  <button type="button" onClick={() => openEdit(address)} className="inline-flex items-center gap-1 font-semibold hover:text-[#3B2B21]">
                    <Pencil className="h-3.5 w-3.5" />编辑
                  </button>
                  <button type="button" onClick={() => void remove(address)} className="inline-flex items-center gap-1 font-semibold text-[#B5442E]">
                    <Trash2 className="h-3.5 w-3.5" />删除
                  </button>
                </div>
              </div>
            </article>
          ))}

          <button
            type="button"
            onClick={openNew}
            className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-br from-[#F07F5A] to-[#DE5D39] py-3.5 text-[15px] font-bold text-[#FFFDF9] shadow-[0_6px_16px_rgba(222,93,57,0.28)]"
          >
            <Plus className="h-4 w-4" />
            <span>新增上门地址</span>
          </button>
        </section>
      )}
    </div>
  );
}
