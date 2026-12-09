"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { ErrorState, LoadingState } from "@/components/ui";
import { AddressMapPicker, type PickedGeo } from "@/components/address/AddressMapPicker";
import { CURRENT_LOCATION_DETAIL, type ServiceAddressView } from "@/lib/contracts/service-address";
import { nearestPlace, regionCountries, regionProvinces } from "@/lib/regions";

type Form = {
  label: "家" | "公司" | "其他";
  country: string;
  province: string;
  city: string;
  cityText: string;
  district: string;
  detail: string;
  isDefault: boolean;
  latitude: number;
  longitude: number;
  hasCoords: boolean;
  /** Canonical region the coordinates were resolved from, used to detect detail/region drift. */
  resolvedRegion: string;
};

const OTHER_CITY = "其他城市（手动填写）";
// Fixed map viewport seed only; never treated as the user's real location (hasCoords stays false).
const DEFAULT_LAT = 39.9834;
const DEFAULT_LNG = 116.3184;

const blank: Form = {
  label: "家",
  country: "中国",
  province: "北京市",
  city: "北京市",
  cityText: "",
  district: "海淀区",
  detail: "",
  isDefault: false,
  latitude: DEFAULT_LAT,
  longitude: DEFAULT_LNG,
  hasCoords: false,
  resolvedRegion: "",
};

const countryNames = [...regionCountries]
  .sort((a, b) => (a.name === "中国" ? -1 : b.name === "中国" ? 1 : 0))
  .map((item) => item.name);
const provinceOf = (name: string) => regionProvinces.find((item) => item.n === name);
const cityList = (province: string) => provinceOf(province)?.cities ?? [];
const districtList = (province: string, city: string) =>
  cityList(province).find((item) => item.n === city)?.districts?.map((item) => item.n) ?? [];

function regionSignature(country: string, province: string, city: string, district: string): string {
  return [country, province, city, district].filter(Boolean).join("|");
}

function payload(form: Form) {
  const city = form.country === "中国" && form.city === OTHER_CITY ? form.cityText.trim() : form.city.trim();
  return {
    label: form.label,
    country: form.country,
    ...(form.province.trim() ? { province: form.province.trim() } : {}),
    city: city || form.province.trim() || "北京市",
    district: form.district.trim() || city || "海淀区",
    detail: form.detail.trim() || CURRENT_LOCATION_DETAIL,
    isDefault: form.isDefault,
    ...(form.hasCoords
      ? {
          latitude: Number(form.latitude.toFixed(5)),
          longitude: Number(form.longitude.toFixed(5)),
          locationSource: "DEVICE" as const,
        }
      : {}),
  };
}

async function responseData(response: Response) {
  const body = (await response.json().catch(() => null)) as { data?: unknown; error?: { message?: string } } | null;
  if (!response.ok) throw new Error(body?.error?.message ?? "地址操作没有完成，请重试");
  return body?.data as Record<string, unknown> | undefined;
}

/** Classify the geocode API response into a distinct UI-facing state. */
type GeoFetchOutcome =
  | { status: "ok"; result: PickedGeo }
  | { status: "none" }
  | { status: "timeout" }
  | { status: "error" };

async function fetchReverse(lat: number, lng: number, signal: AbortSignal): Promise<GeoFetchOutcome> {
  try {
    const res = await fetch(
      `/api/addresses/geocode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
      { cache: "no-store", signal },
    );
    if (res.status === 504) return { status: "timeout" };
    if (!res.ok) return { status: "error" };
    const body = (await res.json().catch(() => null)) as { data?: { result?: PickedGeo } } | null;
    const result = body?.data?.result;
    if (!result) return { status: "none" };
    return { status: "ok", result };
  } catch {
    if (signal.aborted) return { status: "error" };
    return { status: "error" };
  }
}

export function AddressBook({ conversationId, backHref = "/mobile/me" }: { conversationId?: string; backHref?: string }) {
  const [addresses, setAddresses] = useState<ServiceAddressView[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [showForm, setShowForm] = useState(false);
  const [showManualRegion, setShowManualRegion] = useState(false);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detailHint, setDetailHint] = useState("");
  const locateAbort = useRef<AbortController | null>(null);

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

  useEffect(() => {
    return () => locateAbort.current?.abort();
  }, []);

  const openNew = () => {
    setEditingId(null);
    setForm({ ...blank, isDefault: addresses.length === 0 });
    setShowForm(true);
    setShowManualRegion(false);
    setError("");
    setNotice("");
    setDetailHint("");
  };

  const openEdit = (address: ServiceAddressView) => {
    const known = address.country === "中国" && cityList(address.province ?? "").some((item) => item.n === address.city);
    setEditingId(address.id);
    setForm({
      label: address.label,
      country: address.country,
      province: address.province ?? "",
      city: address.country === "中国" && !known ? OTHER_CITY : address.city,
      cityText: known || address.country !== "中国" ? "" : address.city,
      district: address.district,
      detail: address.detail,
      isDefault: address.isDefault,
      latitude: address.latitude ?? DEFAULT_LAT,
      longitude: address.longitude ?? DEFAULT_LNG,
      hasCoords: address.latitude != null && address.longitude != null,
      resolvedRegion: regionSignature(
        address.country,
        address.province ?? "",
        address.country === "中国" && !known ? address.city : address.city,
        address.district,
      ),
    });
    setShowForm(true);
    setShowManualRegion(false);
    setError("");
    setNotice("");
    setDetailHint("");
  };

  const applyGeoPick = useCallback((geo: PickedGeo) => {
    setForm((prev) => {
      const matchedProvince = regionProvinces.find(
        (p) => geo.province && (p.n === geo.province || p.n.startsWith(geo.province.replace(/省|市|自治区/g, ""))),
      )?.n;
      const nextProvince = matchedProvince || geo.province || prev.province;
      const knownCity = nextProvince && cityList(nextProvince).some((c) => c.n === geo.city);
      const nextCity = geo.country === "中国" && nextProvince && !knownCity && geo.city ? OTHER_CITY : geo.city || prev.city;
      const nextCityText = geo.country === "中国" && nextProvince && !knownCity && geo.city ? geo.city : "";
      const nextDistrict = geo.district || geo.city || prev.district;

      // Backfill detail from street/POI only when the user has not typed door text yet.
      const hasUserDoorText =
        prev.detail.trim().length > 0 &&
        prev.detail.trim() !== CURRENT_LOCATION_DETAIL &&
        prev.detail.trim() !== geo.street.trim() &&
        prev.detail.trim() !== (geo.street + "").trim();
      const suggestedDetail = [geo.street, "/addr"].slice(0, 1).join("") && geo.street ? geo.street : geo.displayName;

      // Preserve the user's own door text; surface a mismatch hint when the region shifted.
      const prevRegion = prev.resolvedRegion;
      const nextRegion = regionSignature(geo.country || prev.country, nextProvince, nextCity, nextDistrict);
      if (hasUserDoorText && prevRegion && prevRegion !== nextRegion) {
        setDetailHint(`地图选点与已填门牌「${prev.detail.slice(0, 12)}」可能不一致，请确认后保存`);
      } else {
        setDetailHint("");
      }

      return {
        ...prev,
        country: geo.country || "中国",
        province: nextProvince,
        city: nextCity,
        cityText: nextCityText,
        district: nextDistrict,
        detail: hasUserDoorText ? prev.detail : (suggestedDetail && suggestedDetail !== prev.detail ? suggestedDetail : prev.detail),
        latitude: geo.latitude,
        longitude: geo.longitude,
        hasCoords: true,
        resolvedRegion: nextRegion,
      };
    });
  }, []);

  const locateNow = () => {
    if (locating) return;
    if (!window.isSecureContext) {
      setError("当前页面不是 HTTPS，浏览器限制定位；可直接拖动地图选点或搜索小区名称。");
      return;
    }
    if (!navigator.geolocation) {
      setError("当前浏览器不支持定位，请拖动地图选点或手动填写。");
      return;
    }
    locateAbort.current?.abort();
    const controller = new AbortController();
    locateAbort.current = controller;
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        // Browser geolocation returns WGS84; keep it canonical end-to-end.
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        try {
          const outcome = await fetchReverse(lat, lng, controller.signal);
          if (controller.signal.aborted) return;
          if (outcome.status === "ok") {
            applyGeoPick({ ...outcome.result, latitude: lat, longitude: lng });
            setNotice("已定位当前位置，可拖动地图微调并补充门牌号");
          } else if (outcome.status === "timeout") {
            applyGeoPick({
              displayName: `${lat}, ${lng}`,
              country: "中国",
              province: form.province,
              city: form.city === OTHER_CITY ? "" : form.city,
              district: form.district,
              street: "",
              latitude: lat,
              longitude: lng,
            });
            setNotice("定位成功，但地址识别超时，请拖动地图或手动补充地区");
          } else {
            const place = nearestPlace(lat, lng);
            applyGeoPick({
              displayName: place ? [place.province, place.city, place.district].filter(Boolean).join(" ") : `${lat}, ${lng}`,
              country: place?.country || "中国",
              province: place?.province || "",
              city: place?.city || "",
              district: place?.district || place?.city || "",
              street: "",
              latitude: lat,
              longitude: lng,
            });
            setNotice("已获取坐标，地址识别未完成，请拖动地图微调或手动补充街道与门牌");
          }
        } catch {
          if (controller.signal.aborted) return;
          setError("定位识别失败，请拖动地图或手动填写地区");
        } finally {
          if (!controller.signal.aborted) setLocating(false);
        }
      },
      (failure) => {
        if (controller.signal.aborted) return;
        setLocating(false);
        setError(
          failure.code === failure.PERMISSION_DENIED
            ? "未获得定位权限，可直接搜索小区或拖动地图选点"
            : "暂时无法获取定位，请拖动地图或手动选择地区",
        );
      },
      { enableHighAccuracy: false, timeout: 8_000, maximumAge: 60_000 },
    );
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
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
      setDetailHint("");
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

  // Search city context: prefer resolved city, then manual region, then province.
  const searchCity = useMemo(() => {
    if (form.country !== "中国") return form.city.trim();
    if (form.city === OTHER_CITY) return form.cityText.trim();
    return form.city.trim() || form.province.trim();
  }, [form.country, form.city, form.cityText, form.province]);

  if (status === "loading") return <LoadingState title="正在打开服务地址" />;
  if (status === "error") return <ErrorState title={error || "地址簿暂时打不开"} />;

  const cityDisplay = form.country === "中国" && form.city === OTHER_CITY ? form.cityText || "其他城市" : form.city;
  const pickedSummary = [
    form.country !== "中国" ? form.country : "",
    form.province,
    cityDisplay !== form.province ? cityDisplay : "",
    form.district,
  ]
    .filter(Boolean)
    .join(" · ");
  const cities = cityList(form.province);
  const districts = districtList(form.province, form.city);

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
        <section className="space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-extrabold text-[#3B2B21]">{editingId ? "编辑上门地址" : "新增上门地址"}</h2>
            {addresses.length > 0 && (
              <button type="button" onClick={() => setShowForm(false)} className="text-xs font-semibold text-[#8B7668] hover:text-[#3B2B21]">
                查看已存地址（{addresses.length}）
              </button>
            )}
          </div>

          <AddressMapPicker
            latitude={form.latitude}
            longitude={form.longitude}
            city={searchCity}
            onPick={applyGeoPick}
            onLocateRequest={locateNow}
            locating={locating}
          />

          <div className="rounded-2xl border border-[#F2D8C7] bg-[#FFF6EE] px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[14px] font-bold text-[#3B2B21]">{pickedSummary || "请在地图选点或手动选择地区"}</div>
                <div className="mt-0.5 text-[11.5px] text-[#8B7668]">
                  {form.hasCoords ? "已获取坐标 · 仅用于匹配附近宠托师，不进入 AI 对话" : "可拖动上方地图选点，或展开手动选择省市区"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowManualRegion((v) => !v)}
                className="shrink-0 rounded-full border border-[#EBC9B5] bg-[#FFFDF9] px-2.5 py-1 text-[11px] font-bold text-[#C94F35]"
              >
                {showManualRegion ? "收起地区" : "手选省市"}
              </button>
            </div>
          </div>

          {showManualRegion && (
            <div className="grid grid-cols-2 gap-2.5 rounded-2xl border border-[#EFE3D5] bg-[#FFFDF9] p-3">
              <label className="text-xs font-semibold text-[#7E6A5D]">
                国家/地区
                <select
                  value={form.country}
                  onChange={(e) => setForm((prev) => ({ ...prev, country: e.target.value, province: "", city: "", cityText: "", district: "", resolvedRegion: "" }))}
                  className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                >
                  {countryNames.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </label>

              {form.country === "中国" ? (
                <>
                  <label className="text-xs font-semibold text-[#7E6A5D]">
                    省 / 直辖市
                    <select
                      value={form.province}
                      onChange={(e) => {
                        const nextP = e.target.value;
                        const firstCity = cityList(nextP)[0]?.n ?? "";
                        const firstDist = districtList(nextP, firstCity)[0] ?? "";
                        setForm((prev) => ({ ...prev, province: nextP, city: firstCity, cityText: "", district: firstDist, resolvedRegion: "" }));
                      }}
                      className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                    >
                      <option value="">请选择</option>
                      {regionProvinces.map((p) => (
                        <option key={p.n} value={p.n}>{p.n}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-[#7E6A5D]">
                    城市
                    <select
                      value={form.city}
                      onChange={(e) => {
                        const nextC = e.target.value;
                        const firstDist = districtList(form.province, nextC)[0] ?? "";
                        setForm((prev) => ({ ...prev, city: nextC, district: firstDist, resolvedRegion: "" }));
                      }}
                      className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                    >
                      {cities.map((c) => (
                        <option key={c.n} value={c.n}>{c.n}</option>
                      ))}
                      <option value={OTHER_CITY}>{OTHER_CITY}</option>
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-[#7E6A5D]">
                    区 / 县
                    {districts.length > 0 ? (
                      <select
                        value={form.district}
                        onChange={(e) => setForm((prev) => ({ ...prev, district: e.target.value }))}
                        className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                      >
                        {districts.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={form.district}
                        onChange={(e) => setForm((prev) => ({ ...prev, district: e.target.value }))}
                        placeholder="如：南山区"
                        className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                      />
                    )}
                  </label>
                </>
              ) : (
                <>
                  <label className="text-xs font-semibold text-[#7E6A5D]">
                    城市
                    <input
                      value={form.city}
                      onChange={(e) => setForm((prev) => ({ ...prev, city: e.target.value }))}
                      placeholder="请输入城市"
                      className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                    />
                  </label>
                  <label className="col-span-2 text-xs font-semibold text-[#7E6A5D]">
                    区 / 街道
                    <input
                      value={form.district}
                      onChange={(e) => setForm((prev) => ({ ...prev, district: e.target.value }))}
                      placeholder="区或街道名称"
                      className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                    />
                  </label>
                </>
              )}
              {form.country === "中国" && form.city === OTHER_CITY && (
                <label className="col-span-2 text-xs font-semibold text-[#7E6A5D]">
                  手动填写城市名
                  <input
                    value={form.cityText}
                    onChange={(e) => setForm((prev) => ({ ...prev, cityText: e.target.value }))}
                    placeholder="如：佛山市"
                    className="mt-1 h-9 w-full rounded-xl border border-[#E6D9CC] bg-[#FFFBF5] px-2.5 text-xs text-[#3B2B21]"
                  />
                </label>
              )}
            </div>
          )}

          <div className="space-y-3 rounded-2xl border border-[#EFE3D5] bg-[#FFFDF9] p-3.5">
            <label className="block text-xs font-semibold text-[#7E6A5D]">
              门牌号 / 详细地址
              <input
                value={form.detail}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, detail: e.target.value }));
                  if (detailHint) setDetailHint("");
                }}
                placeholder="小区楼栋、单元门牌号（如：3号楼 2单元 1201）"
                className="mt-1.5 h-10 w-full rounded-xl border border-[#E8DACB] bg-[#FFFBF5] px-3 text-[13.5px] text-[#3B2B21] outline-none focus:border-[#E8674A]"
              />
              {detailHint && (
                <span className="mt-1 block text-[11px] font-medium text-[#B5442E]" role="status">
                  {detailHint}
                </span>
              )}
            </label>

            <div>
              <div className="text-xs font-semibold text-[#7E6A5D]">地址标签</div>
              <div className="mt-1.5 flex gap-2">
                {(["家", "公司", "其他"] as const).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, label: tag }))}
                    className={`rounded-full border px-4 py-1.5 text-xs font-bold transition ${
                      form.label === tag
                        ? "border-[#E8674A] bg-[#FFF0E8] text-[#C94F35]"
                        : "border-[#E6D9CC] bg-[#FFFDF9] text-[#6E594C]"
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-center justify-between pt-1">
              <span className="text-[13px] font-semibold text-[#3B2B21]">设为默认上门地址</span>
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm((prev) => ({ ...prev, isDefault: e.target.checked }))}
                className="h-4 w-4 accent-[#E8674A]"
              />
            </label>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void save()}
            className="w-full rounded-2xl bg-gradient-to-br from-[#F07F5A] to-[#DE5D39] py-3.5 text-[15px] font-bold text-[#FFFDF9] shadow-[0_6px_16px_rgba(222,93,57,0.28)] disabled:opacity-60"
          >
            {busy ? "正在保存…" : conversationId ? "保存并用于本次照护" : "保存常用上门地址"}
          </button>
        </section>
      ) : (
        <section className="space-y-3">
          {addresses.map((address) => (
            <article key={address.id} className="rounded-2xl border border-[#EFE3D5] bg-[#FFFDF9] p-3.5 shadow-[0_3px_10px_rgba(59,43,33,0.04)]">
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
