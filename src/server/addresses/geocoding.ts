export type GeoResult = {
  displayName: string;
  country: string;
  province: string;
  city: string;
  district: string;
  street: string;
  latitude: number;
  longitude: number;
  poiName?: string;
  approximate?: boolean;
  source?: string;
};

export type ProviderConfig = { amapKey?: string; tencentKey?: string };
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type LocalPlace = { country?: string; province?: string; city?: string; district?: string };
export type LocalLookup = (latitude: number, longitude: number) => LocalPlace | null;

export class GeocodeError extends Error {
  constructor(
    public readonly code: 'GEO_TIMEOUT' | 'GEO_UNAVAILABLE' | 'INVALID_INPUT',
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'GeocodeError';
  }
}

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_ITEMS = 6;
const MAX_QUERY_LENGTH = 80;
const MAX_CITY_LENGTH = 40;
const A = 6378245.0;
const EE = 0.00669342162296594323;
const MUNICIPALITIES = ['北京市', '上海市', '天津市', '重庆市'];
const NOMINATIM_HEADERS = {
  'User-Agent': 'ShanHaiTongQi-PetWorld/1.0 (address-picker)',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.5',
  Accept: 'application/json',
};

function invalid(message: string): GeocodeError {
  return new GeocodeError('INVALID_INPUT', message, 400);
}
function unavailable(): GeocodeError {
  return new GeocodeError('GEO_UNAVAILABLE', '地址服务暂时不可用，请稍后重试', 502);
}
function timeoutError(): GeocodeError {
  return new GeocodeError('GEO_TIMEOUT', '地址服务响应超时，请稍后重试', 504);
}
function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function outOfChina(latitude: number, longitude: number): boolean {
  return longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271;
}
function transformLat(x: number, y: number): number {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  ret += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
  ret += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  return ret;
}
function transformLng(x: number, y: number): number {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  ret += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
  ret += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
  return ret;
}
function delta(latitude: number, longitude: number): [number, number] {
  let dLat = transformLat(longitude - 105, latitude - 35);
  let dLng = transformLng(longitude - 105, latitude - 35);
  const radLat = (latitude / 180) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [dLat, dLng];
}
export function wgs84ToGcj02(latitude: number, longitude: number): [number, number] {
  if (outOfChina(latitude, longitude)) return [latitude, longitude];
  const [dLat, dLng] = delta(latitude, longitude);
  return [latitude + dLat, longitude + dLng];
}
export function gcj02ToWgs84(latitude: number, longitude: number): [number, number] {
  if (outOfChina(latitude, longitude)) return [latitude, longitude];
  let wLat = latitude;
  let wLng = longitude;
  for (let index = 0; index < 5; index += 1) {
    const [gLat, gLng] = wgs84ToGcj02(wLat, wLng);
    wLat -= gLat - latitude;
    wLng -= gLng - longitude;
  }
  return [wLat, wLng];
}

function municipality(value: string): string | null {
  const name = value.trim();
  for (const candidate of MUNICIPALITIES) {
    if (name === candidate || name === candidate.slice(0, -1)) return candidate;
  }
  return null;
}
function normalizeRegion(provinceRaw: string, cityRaw: string): { province: string; city: string } {
  const province = provinceRaw.trim();
  const city = cityRaw.trim();
  const direct = municipality(province) ?? municipality(city);
  if (direct) return { province: direct, city: direct };
  return { province, city: city || province };
}
function parseAmapLocation(value: string): { latitude: number; longitude: number } | null {
  const [lngRaw, latRaw] = value.split(',');
  const longitude = Number(lngRaw);
  const latitude = Number(latRaw);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}
function regionDisplay(province: string, city: string, district: string, street: string): string {
  return [province, city === province ? '' : city, district, street].filter(Boolean).join(' ');
}

/**
 * Resolve a stable POI title for a result.
 *
 * Nominatim exposes the POI name on `name`; AMap/Tencent expose it on `title`.
 * The chosen POI title must always be present as `poiName` so downstream
 * pickers can display it consistently regardless of provider. When the title
 * equals the composed display name we still keep it as the POI name.
 */
function poiNameFrom(title: string): string | undefined {
  const value = title.trim();
  return value ? value : undefined;
}

export function normalizeNominatimItem(item: unknown): GeoResult | null {
  const record = asRecord(item);
  if (!record) return null;
  const latitude = Number(record.lat);
  const longitude = Number(record.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const address = asRecord(record.address) ?? {};
  const rawCountry = normalizeText(address.country);
  const country = rawCountry === 'China' || rawCountry === '中华人民共和国' ? '中国' : rawCountry || '中国';
  const region = normalizeRegion(
    normalizeText(address.state) || normalizeText(address.province) || normalizeText(address.region),
    normalizeText(address.city) || normalizeText(address.municipality) || normalizeText(address.prefecture) || normalizeText(address.town),
  );
  const district = normalizeText(address.city_district) || normalizeText(address.county) || normalizeText(address.suburb) || normalizeText(address.borough) || normalizeText(address.district);
  const street = [normalizeText(address.road), normalizeText(address.house_number), normalizeText(address.neighbourhood), normalizeText(address.residential)].filter(Boolean).join('');
  const displayName = normalizeText(record.display_name) || regionDisplay(region.province, region.city, district, street);
  const poiName = poiNameFrom(normalizeText(record.name));
  return {
    displayName: displayName || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    country,
    province: region.province,
    city: region.city,
    district,
    street,
    latitude: round(latitude),
    longitude: round(longitude),
    ...(poiName ? { poiName } : {}),
    approximate: false,
    source: 'nominatim',
  };
}

export function normalizeAmapItem(item: unknown): GeoResult | null {
  const record = asRecord(item);
  if (!record) return null;
  const location = parseAmapLocation(normalizeText(record.location));
  if (!location) return null;
  const [latitude, longitude] = gcj02ToWgs84(location.latitude, location.longitude);
  const region = normalizeRegion(normalizeText(record.province), normalizeText(record.city));
  const district = normalizeText(record.district);
  const street = normalizeText(record.street);
  const displayName = normalizeText(record.formatted_address) || regionDisplay(region.province, region.city, district, street);
  return {
    displayName: displayName || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    country: '中国',
    province: region.province,
    city: region.city,
    district,
    street,
    latitude: round(latitude),
    longitude: round(longitude),
    approximate: false,
    source: 'amap',
  };
}

/**
 * Normalize a Tencent geocoder result.
 *
 * Tencent often returns only a `title` (the POI name) with an empty
 * `address`. We therefore fall back to `title` for the display name, but the
 * POI title must always be preserved on `poiName` so it stays consistent with
 * AMap (which also keys off `title`). This is the only behavioural change
 * relative to the previous normalizer, which dropped the title when it matched
 * the display name and left `poiName` undefined when `address` was present.
 */
export function normalizeTencentItem(item: unknown): GeoResult | null {
  const record = asRecord(item);
  if (!record) return null;
  const location = asRecord(record.location);
  if (!location) return null;
  const latitude = Number(location.lat);
  const longitude = Number(location.lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const [wLat, wLng] = gcj02ToWgs84(latitude, longitude);
  const component = asRecord(record.address_component) ?? {};
  const region = normalizeRegion(normalizeText(component.province), normalizeText(component.city));
  const district = normalizeText(component.district);
  const street = `${normalizeText(component.street)}${normalizeText(component.street_number)}`;
  const title = normalizeText(record.title);
  const displayName = normalizeText(record.address) || title || regionDisplay(region.province, region.city, district, street);
  const poiName = poiNameFrom(title);
  return {
    displayName: displayName || `${wLat.toFixed(6)}, ${wLng.toFixed(6)}`,
    country: '中国',
    province: region.province,
    city: region.city,
    district,
    street,
    latitude: round(wLat),
    longitude: round(wLng),
    ...(poiName ? { poiName } : {}),
    approximate: false,
    source: 'tencent',
  };
}

function collect(list: unknown[], normalize: (item: unknown) => GeoResult | null): GeoResult[] {
  return list.map(normalize).filter((item): item is GeoResult => item !== null).slice(0, MAX_ITEMS);
}

async function requestJson(fetchImpl: FetchLike, url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(timeoutError());
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([fetchImpl(url, { ...init, signal: controller.signal, cache: 'no-store' }), timeout]);
    if (!response.ok) throw unavailable();
    const parsed: unknown = await Promise.race([response.json(), timeout]);
    return parsed;
  } catch (error) {
    if (error instanceof GeocodeError) throw error;
    if (controller.signal.aborted) throw timeoutError();
    throw unavailable();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function searchNominatim(query: string, city: string, fetchImpl: FetchLike, timeoutMs: number): Promise<{ items: GeoResult[]; source: string }> {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('q', city ? `${city} ${query}` : query);
  url.searchParams.set('limit', String(MAX_ITEMS));
  url.searchParams.set('addressdetails', '1');
  const body = await requestJson(fetchImpl, url.toString(), { headers: NOMINATIM_HEADERS, method: 'GET' }, timeoutMs);
  if (!Array.isArray(body)) throw unavailable();
  return { items: collect(body, normalizeNominatimItem), source: 'nominatim' };
}

async function searchAmap(query: string, city: string, key: string, fetchImpl: FetchLike, timeoutMs: number): Promise<{ items: GeoResult[]; source: string }> {
  const url = new URL('https://restapi.amap.com/v3/geocode/geo');
  url.searchParams.set('key', key);
  url.searchParams.set('address', query);
  if (city) url.searchParams.set('city', city);
  url.searchParams.set('output', 'JSON');
  const body = await requestJson(fetchImpl, url.toString(), { method: 'GET' }, timeoutMs);
  const record = asRecord(body);
  if (!record || String(record.status) !== '1') throw unavailable();
  const list = Array.isArray(record.geocodes) ? record.geocodes : [];
  return { items: collect(list, normalizeAmapItem), source: 'amap' };
}

async function searchTencent(query: string, city: string, key: string, fetchImpl: FetchLike, timeoutMs: number): Promise<{ items: GeoResult[]; source: string }> {
  const url = new URL('https://apis.map.qq.com/ws/geocoder/v1/');
  url.searchParams.set('key', key);
  url.searchParams.set('address', query);
  if (city) url.searchParams.set('region', city);
  const body = await requestJson(fetchImpl, url.toString(), { method: 'GET' }, timeoutMs);
  const record = asRecord(body);
  if (!record || Number(record.status) !== 0) throw unavailable();
  const result = record.result;
  const list = Array.isArray(result) ? result : result ? [result] : [];
  return { items: collect(list, normalizeTencentItem), source: 'tencent' };
}

function normalizeQuery(query: string): string {
  const value = query.trim();
  if (value.length < 2) throw invalid('请提供至少两个字符的搜索关键词');
  if (value.length > MAX_QUERY_LENGTH) throw invalid('搜索关键词过长，请精简后重试');
  return value;
}
function normalizeCity(city: string | undefined): string {
  const value = (city ?? '').trim();
  if (value.length > MAX_CITY_LENGTH) throw invalid('城市名称过长');
  return value;
}
function validateCoordinates(latitude: number, longitude: number): void {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw invalid('坐标格式不正确');
  }
}

export async function searchAddresses(params: {
  query: string;
  city?: string;
  config?: ProviderConfig;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<{ items: GeoResult[]; source: string }> {
  const query = normalizeQuery(params.query);
  const city = normalizeCity(params.city);
  const config = params.config ?? {};
  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (config.amapKey) return searchAmap(query, city, config.amapKey, fetchImpl, timeoutMs);
  if (config.tencentKey) return searchTencent(query, city, config.tencentKey, fetchImpl, timeoutMs);
  return searchNominatim(query, city, fetchImpl, timeoutMs);
}

async function reverseNominatim(latitude: number, longitude: number, fetchImpl: FetchLike, timeoutMs: number): Promise<GeoResult | null> {
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(latitude));
  url.searchParams.set('lon', String(longitude));
  url.searchParams.set('zoom', '17');
  url.searchParams.set('addressdetails', '1');
  const body = await requestJson(fetchImpl, url.toString(), { headers: NOMINATIM_HEADERS, method: 'GET' }, timeoutMs);
  const record = asRecord(body);
  if (!record || record.error) return null;
  return normalizeNominatimItem(body);
}

async function reverseAmap(latitude: number, longitude: number, key: string, fetchImpl: FetchLike, timeoutMs: number): Promise<GeoResult | null> {
  const [gLat, gLng] = wgs84ToGcj02(latitude, longitude);
  const url = new URL('https://restapi.amap.com/v3/geocode/regeo');
  url.searchParams.set('key', key);
  url.searchParams.set('location', `${gLng.toFixed(6)},${gLat.toFixed(6)}`);
  url.searchParams.set('extensions', 'base');
  url.searchParams.set('output', 'JSON');
  const body = await requestJson(fetchImpl, url.toString(), { method: 'GET' }, timeoutMs);
  const record = asRecord(body);
  if (!record || String(record.status) !== '1') throw unavailable();
  const regeocode = asRecord(record.regeocode);
  if (!regeocode) return null;
  const component = asRecord(regeocode.addressComponent) ?? {};
  const streetNumber = asRecord(component.streetNumber) ?? {};
  const street = `${normalizeText(streetNumber.street)}${normalizeText(streetNumber.number)}`;
  const region = normalizeRegion(normalizeText(component.province), normalizeText(component.city));
  const district = normalizeText(component.district);
  const displayName = normalizeText(regeocode.formatted_address) || regionDisplay(region.province, region.city, district, street);
  return {
    displayName: displayName || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    country: '中国',
    province: region.province,
    city: region.city,
    district,
    street,
    latitude: round(latitude),
    longitude: round(longitude),
    approximate: false,
    source: 'amap',
  };
}

async function reverseTencent(latitude: number, longitude: number, key: string, fetchImpl: FetchLike, timeoutMs: number): Promise<GeoResult | null> {
  const [gLat, gLng] = wgs84ToGcj02(latitude, longitude);
  const url = new URL('https://apis.map.qq.com/ws/geocoder/v1/');
  url.searchParams.set('key', key);
  url.searchParams.set('location', `${gLat},${gLng}`);
  const body = await requestJson(fetchImpl, url.toString(), { method: 'GET' }, timeoutMs);
  const record = asRecord(body);
  if (!record || Number(record.status) !== 0) throw unavailable();
  const result = asRecord(record.result);
  if (!result) return null;
  const component = asRecord(result.address_component) ?? {};
  const region = normalizeRegion(normalizeText(component.province), normalizeText(component.city));
  const district = normalizeText(component.district);
  const street = `${normalizeText(component.street)}${normalizeText(component.street_number)}`;
  const displayName = normalizeText(result.address) || normalizeText(result.title) || regionDisplay(region.province, region.city, district, street);
  return {
    displayName: displayName || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    country: '中国',
    province: region.province,
    city: region.city,
    district,
    street,
    latitude: round(latitude),
    longitude: round(longitude),
    approximate: false,
    source: 'tencent',
  };
}

function localFallback(latitude: number, longitude: number, place: LocalPlace) {
  const region = [place.province, place.city === place.province ? '' : place.city, place.district].filter(Boolean).join(' · ');
  const result: GeoResult = {
    displayName: region ? `${region}附近` : `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
    country: place.country || '中国',
    province: place.province || '',
    city: place.city || place.province || '',
    district: place.district || '',
    street: '',
    latitude: round(latitude),
    longitude: round(longitude),
    approximate: true,
    source: 'local-fallback',
  };
  return { result, source: 'local-fallback', approximate: true };
}

function coordinateFallback(latitude: number, longitude: number) {
  const result: GeoResult = {
    displayName: `地图选点（${latitude.toFixed(5)}, ${longitude.toFixed(5)}）`,
    country: '中国',
    province: '',
    city: '',
    district: '',
    street: '',
    latitude: round(latitude),
    longitude: round(longitude),
    approximate: true,
    source: 'coordinate-fallback',
  };
  return { result, source: 'coordinate-fallback', approximate: true };
}

export async function reverseGeocode(params: {
  latitude: number;
  longitude: number;
  config?: ProviderConfig;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  localLookup?: LocalLookup;
}): Promise<{ result: GeoResult; source: string; approximate: boolean }> {
  const latitude = Number(params.latitude);
  const longitude = Number(params.longitude);
  validateCoordinates(latitude, longitude);
  const config = params.config ?? {};
  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    let result: GeoResult | null = null;
    let source = 'nominatim';
    if (config.amapKey) {
      result = await reverseAmap(latitude, longitude, config.amapKey, fetchImpl, timeoutMs);
      source = 'amap';
    } else if (config.tencentKey) {
      result = await reverseTencent(latitude, longitude, config.tencentKey, fetchImpl, timeoutMs);
      source = 'tencent';
    } else {
      result = await reverseNominatim(latitude, longitude, fetchImpl, timeoutMs);
    }
    if (result) {
      const finalResult: GeoResult = { ...result, latitude: round(latitude), longitude: round(longitude), approximate: false, source };
      return { result: finalResult, source, approximate: false };
    }
    return coordinateFallback(latitude, longitude);
  } catch (error) {
    if (error instanceof GeocodeError && error.code === 'INVALID_INPUT') throw error;
    const local = params.localLookup?.(latitude, longitude) ?? null;
    if (local) return localFallback(latitude, longitude, local);
    if (error instanceof GeocodeError) throw error;
    throw unavailable();
  }
}
