"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Crosshair, Minus, Plus, Search } from "lucide-react";
import { projectForTileProvider, unprojectFromTileProvider, type TileProvider } from "@/lib/geo/coordinates";

export type PickedGeo = {
  displayName: string;
  country: string;
  province: string;
  city: string;
  district: string;
  street: string;
  latitude: number;
  longitude: number;
};

type SearchStatus = "idle" | "loading" | "ready" | "empty" | "timeout" | "error";

const TILE_SIZE = 256;

function latLngToWorld(lat: number, lng: number, zoom: number) {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sin = Math.sin((clampedLat * Math.PI) / 180);
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function worldToLatLng(x: number, y: number, zoom: number) {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng };
}

function summaryOf(geo: PickedGeo): string {
  return [geo.city, geo.district, geo.street].filter(Boolean).join(" · ").slice(0, 26) || geo.displayName.slice(0, 26);
}

/** Read an API response body and derive a typed search failure status. */
function statusForResponse(response: Response): SearchStatus {
  if (response.ok) return "ready";
  if (response.status === 504) return "timeout";
  return "error";
}

export function AddressMapPicker({
  latitude,
  longitude,
  city,
  onPick,
  onLocateRequest,
  locating = false,
}: {
  latitude: number;
  longitude: number;
  city?: string;
  onPick: (geo: PickedGeo) => void;
  onLocateRequest: () => void;
  locating?: boolean;
}) {
  const [center, setCenter] = useState({ lat: latitude, lng: longitude });
  const [zoom, setZoom] = useState(15);
  const [query, setQuery] = useState("");
  const [searchStatus, setSearchStatus] = useState<SearchStatus>("idle");
  const [results, setResults] = useState<PickedGeo[]>([]);
  const [pinLabel, setPinLabel] = useState("拖动地图微调上门位置");
  const [tileMode, setTileMode] = useState<TileProvider>("amap");

  const dragRef = useRef<{ active: boolean; startX: number; startY: number; startWorldX: number; startWorldY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    startWorldX: 0,
    startWorldY: 0,
  });
  const reverseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const reverseAbort = useRef<AbortController | null>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    setCenter({ lat: latitude, lng: longitude });
  }, [latitude, longitude]);

  useEffect(() => {
    return () => {
      if (reverseTimer.current) clearTimeout(reverseTimer.current);
      searchAbort.current?.abort();
      reverseAbort.current?.abort();
    };
  }, []);

  const reverseLookup = useCallback(
    async (lat: number, lng: number) => {
      // Cancel any pending reverse request so an out-of-order reply cannot override the latest pin.
      reverseAbort.current?.abort();
      const controller = new AbortController();
      reverseAbort.current = controller;
      setPinLabel("正在识别位置…");
      try {
        const res = await fetch(
          `/api/addresses/geocode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
          { cache: "no-store", signal: controller.signal },
        );
        const body = (await res.json().catch(() => null)) as { data?: { result?: PickedGeo } } | null;
        if (controller.signal.aborted) return;
        const geo = body?.data?.result;
        if (geo) {
          setPinLabel(summaryOf(geo));
          onPick({ ...geo, latitude: lat, longitude: lng });
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
        // Ignore network hiccup; fall back to raw coordinates below.
      }
      if (controller.signal.aborted) return;
      setPinLabel(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
    },
    [onPick],
  );

  const scheduleReverse = useCallback(
    (lat: number, lng: number) => {
      if (reverseTimer.current) clearTimeout(reverseTimer.current);
      reverseTimer.current = setTimeout(() => {
        void reverseLookup(lat, lng);
      }, 420);
    },
    [reverseLookup],
  );

  const handleSearch = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const q = query.trim();
    if (q.length < 2) return;
    // Abort any prior in-flight search; sequence guard prevents late responses overwriting fresh state.
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const seq = ++searchSeq.current;
    setSearchStatus("loading");
    setResults([]);
    try {
      const params = new URLSearchParams({ q });
      if (city && city.trim()) params.set("city", city.trim());
      const res = await fetch(`/api/addresses/geocode?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== searchSeq.current || controller.signal.aborted) return;
      const status = statusForResponse(res);
      if (status === "timeout" || status === "error") {
        setSearchStatus(status);
        return;
      }
      const body = (await res.json().catch(() => null)) as { data?: { items?: PickedGeo[] } } | null;
      if (seq !== searchSeq.current || controller.signal.aborted) return;
      const items = Array.isArray(body?.data?.items) ? body.data.items : [];
      setResults(items);
      setSearchStatus(items.length > 0 ? "ready" : "empty");
    } catch {
      if (seq !== searchSeq.current || controller.signal.aborted) return;
      setSearchStatus("error");
    }
  };

  const selectSearchResult = (item: PickedGeo) => {
    setCenter({ lat: item.latitude, lng: item.longitude });
    setZoom(16);
    setPinLabel(summaryOf(item));
    setResults([]);
    setSearchStatus("idle");
    onPick(item);
  };

  // The canonical center is WGS84. We only project into the provider frame for tile math.
  const projected = projectForTileProvider(tileMode, center.lat, center.lng);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button,input,form,[data-search-list]")) return;
    const world = latLngToWorld(projected.latitude, projected.longitude, zoom);
    dragRef.current = { active: true, startX: event.clientX, startY: event.clientY, startWorldX: world.x, startWorldY: world.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = event.clientX - dragRef.current.startX;
    const dy = event.clientY - dragRef.current.startY;
    const nextProjected = worldToLatLng(dragRef.current.startWorldX - dx, dragRef.current.startWorldY - dy, zoom);
    const nextWgs = unprojectFromTileProvider(tileMode, nextProjected.lat, nextProjected.lng);
    setCenter({ lat: nextWgs.latitude, lng: nextWgs.longitude });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    scheduleReverse(center.lat, center.lng);
  };

  // Compute a 3x3 slippy tile grid using the provider-projected center point.
  const world = latLngToWorld(projected.latitude, projected.longitude, zoom);
  const centerTileX = Math.floor(world.x / TILE_SIZE);
  const centerTileY = Math.floor(world.y / TILE_SIZE);
  const offsetX = world.x - centerTileX * TILE_SIZE;
  const offsetY = world.y - centerTileY * TILE_SIZE;
  const maxTile = Math.pow(2, zoom);

  const tiles: Array<{ key: string; url: string; left: number; top: number }> = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tx = ((centerTileX + dx) % maxTile + maxTile) % maxTile;
      const ty = centerTileY + dy;
      if (ty < 0 || ty >= maxTile) continue;
      const url =
        tileMode === "amap"
          ? `https://webrd02.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${tx}&y=${ty}&z=${zoom}`
          : `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
      tiles.push({
        key: `${tileMode}-${zoom}-${tx}-${ty}`,
        url,
        left: dx * TILE_SIZE - offsetX,
        top: dy * TILE_SIZE - offsetY,
      });
    }
  }

  const showDropdown = searchStatus === "loading" || searchStatus === "ready" || searchStatus === "empty" || searchStatus === "timeout" || searchStatus === "error";
  const canSearch = searchStatus !== "loading" && query.trim().length >= 2;

  return (
    <div
      className="relative h-[250px] w-full select-none overflow-hidden rounded-[20px] border border-[#E8DACB] bg-[#EFE9DF] touch-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {/* Slippy tiles (provider-projected center) */}
      <div className="pointer-events-none absolute left-1/2 top-1/2">
        {tiles.map((t) => (
          <img
            key={t.key}
            src={t.url}
            alt=""
            draggable={false}
            onError={() => {
              if (tileMode === "amap") setTileMode("osm");
            }}
            style={{ position: "absolute", left: t.left, top: t.top, width: TILE_SIZE, height: TILE_SIZE, maxWidth: "none" }}
          />
        ))}
      </div>

      {/* Floating search bar: single outline, button fused inside */}
      <form
        onSubmit={handleSearch}
        className="absolute left-3 right-3 top-3 z-20 flex items-center gap-2 rounded-full border border-[#E6D6C7] bg-[#FFFDF9]/95 px-1 py-0.5 shadow-sm backdrop-blur"
      >
        <Search className="ml-2 h-4 w-4 shrink-0 text-[#9A8578]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={city ? `在${city}搜索小区、写字楼或街道` : "搜索小区、写字楼或街道"}
          className="min-w-0 flex-1 bg-transparent px-1 text-[13.5px] text-[#3B2B21] outline-none placeholder:text-[#A59285]"
        />
        <button
          type="submit"
          disabled={!canSearch}
          className="shrink-0 rounded-full bg-[#E8674A] px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
        >
          {searchStatus === "loading" ? "搜索中" : "搜索"}
        </button>
      </form>

      {/* Search results / status dropdown */}
      {showDropdown && (
        <div
          data-search-list
          className="absolute left-3 right-3 top-14 z-30 max-h-40 overflow-y-auto rounded-2xl border border-[#E6D6C7] bg-[#FFFDF9]/98 p-1 shadow-lg"
          role="listbox"
        >
          {searchStatus === "loading" && (
            <div className="px-3 py-2 text-xs text-[#8B7668]" role="status">正在搜索地址…</div>
          )}
          {searchStatus === "empty" && (
            <div className="px-3 py-2 text-xs text-[#8B7668]" role="status">没有找到匹配地址，请换个关键词或拖动地图选点</div>
          )}
          {searchStatus === "timeout" && (
            <div className="px-3 py-2 text-xs font-medium text-[#B5442E]" role="alert">地址搜索超时，请稍后重试或拖动地图选点</div>
          )}
          {searchStatus === "error" && (
            <div className="px-3 py-2 text-xs font-medium text-[#B5442E]" role="alert">地址搜索暂时不可用，请稍后重试或拖动地图选点</div>
          )}
          {searchStatus === "ready" &&
            results.map((item, idx) => (
              <button
                key={`${item.latitude}-${item.longitude}-${idx}`}
                type="button"
                role="option"
                onClick={() => selectSearchResult(item)}
                className="block w-full rounded-xl px-3 py-2 text-left text-xs text-[#3B2B21] hover:bg-[#FFF3E8]"
              >
                <div className="truncate font-semibold">
                  {[item.city, item.district, item.street].filter(Boolean).join(" · ") || item.displayName}
                </div>
                <div className="truncate text-[11px] text-[#9A8578]">{item.displayName}</div>
              </button>
            ))}
        </div>
      )}

      {/* Center coral pin (fixed screen position) */}
      <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-full">
        <div className="mb-1 whitespace-nowrap rounded-full bg-[#3B2B21]/90 px-2.5 py-1 text-[11px] font-semibold text-[#FFFDF9] shadow">
          {pinLabel}
        </div>
        <div className="mx-auto h-6 w-6 -rotate-45 rounded-full rounded-bl-none border-2 border-[#FFFDF9] bg-[#E8674A] shadow-md" />
      </div>

      {/* Zoom controls */}
      <div className="absolute bottom-3 left-3 z-20 flex flex-col overflow-hidden rounded-xl border border-[#E6D6C7] bg-[#FFFDF9]/95 shadow-sm">
        <button type="button" aria-label="放大地图" onClick={() => setZoom((z) => Math.min(18, z + 1))} className="flex h-8 w-8 items-center justify-center text-[#5A4638] hover:bg-[#FFF2E7]">
          <Plus className="h-4 w-4" />
        </button>
        <div className="h-px bg-[#EFE4D6]" />
        <button type="button" aria-label="缩小地图" onClick={() => setZoom((z) => Math.max(4, z - 1))} className="flex h-8 w-8 items-center justify-center text-[#5A4638] hover:bg-[#FFF2E7]">
          <Minus className="h-4 w-4" />
        </button>
      </div>

      {/* Locate button */}
      <button
        type="button"
        disabled={locating}
        onClick={onLocateRequest}
        className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 rounded-full border border-[#E6D6C7] bg-[#FFFDF9]/95 px-3 py-1.5 text-xs font-bold text-[#3B2B21] shadow-sm hover:bg-[#FFF3E8] disabled:opacity-60"
      >
        <Crosshair className="h-3.5 w-3.5 text-[#E8674A]" />
        <span>{locating ? "定位中…" : "定位当前位置"}</span>
      </button>
    </div>
  );
}
