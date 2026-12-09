import { describe, expect, it, vi } from 'vitest';
import {
  GeocodeError,
  normalizeAmapItem,
  normalizeNominatimItem,
  normalizeTencentItem,
  reverseGeocode,
  searchAddresses,
  type FetchLike,
} from '@/server/addresses/geocoding';
import {
  gcj02ToWgs84,
  projectForTileProvider,
  unprojectFromTileProvider,
  wgs84ToGcj02,
} from '@/lib/geo/coordinates';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fetchReturning(body: unknown, status = 200): FetchLike {
  return vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(body, status));
}

/** Fetch stub that never resolves until its AbortSignal fires — exercises the timeout path. */
function hangingFetch(): FetchLike {
  return vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal) {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }
    });
  });
}

describe('coordinate transforms', () => {
  it('round-trips GCJ02 <-> WGS84 within centimeter tolerance near Beijing', () => {
    const wgs = { latitude: 39.9834, longitude: 116.3184 };
    const [gLat, gLng] = wgs84ToGcj02(wgs.latitude, wgs.longitude);
    expect(gLat).not.toBeCloseTo(wgs.latitude, 4);
    const [wLat, wLng] = gcj02ToWgs84(gLat, gLng);
    expect(wLat).toBeCloseTo(wgs.latitude, 5);
    expect(wLng).toBeCloseTo(wgs.longitude, 5);
  });

  it('leaves coordinates outside China untouched', () => {
    const [lat, lng] = wgs84ToGcj02(48.8566, 2.3522);
    expect(lat).toBe(48.8566);
    expect(lng).toBe(2.3522);
  });

  it('projects only for the amap provider at tile boundary', () => {
    const wgs = { latitude: 31.2304, longitude: 121.4737 };
    const amap = projectForTileProvider('amap', wgs.latitude, wgs.longitude);
    expect(amap.latitude).not.toBeCloseTo(wgs.latitude, 5);
    const osm = projectForTileProvider('osm', wgs.latitude, wgs.longitude);
    expect(osm).toEqual(wgs);
    const back = unprojectFromTileProvider('amap', amap.latitude, amap.longitude);
    expect(back.latitude).toBeCloseTo(wgs.latitude, 5);
    expect(back.longitude).toBeCloseTo(wgs.longitude, 5);
  });
});

describe('normalizers', () => {
  it('normalizes a Nominatim item into canonical WGS84 with municipality update', () => {
    const geo = normalizeNominatimItem({
      lat: '39.9834',
      lon: '116.3184',
      name: '中关村',
      display_name: '中关村, 海淀区, 北京市, 中国',
      address: { state: '北京市', city: '北京市', city_district: '海淀区', road: '中关村大街' },
    });
    expect(geo).not.toBeNull();
    expect(geo?.province).toBe('北京市');
    expect(geo?.city).toBe('北京市');
    expect(geo?.district).toBe('海淀区');
    expect(geo?.latitude).toBe(39.9834);
    expect(geo?.source).toBe('nominatim');
  });

  it('rejects a Nominatim item with non-numeric coordinates', () => {
    expect(normalizeNominatimItem({ lat: 'nope', lon: '1' })).toBeNull();
  });

  it('converts AMap GCJ02 location back to WGS84', () => {
    const [gLat, gLng] = wgs84ToGcj02(39.9834, 116.3184);
    const geo = normalizeAmapItem({
      location: `${gLng},${gLat}`,
      province: '北京市',
      city: '北京市',
      district: '海淀区',
      street: '中关村大街',
      formatted_address: '北京市海淀区中关村大街',
    });
    expect(geo).not.toBeNull();
    expect(geo?.latitude).toBeCloseTo(39.9834, 4);
    expect(geo?.longitude).toBeCloseTo(116.3184, 4);
    expect(geo?.source).toBe('amap');
  });

  it('converts Tencent GCJ02 coordinates to WGS84 and joins street number', () => {
    const [gLat, gLng] = wgs84ToGcj02(22.5431, 114.0579);
    const geo = normalizeTencentItem({
      location: { lat: gLat, lng: gLng },
      title: '腾讯大厦',
      address_component: { province: '广东省', city: '深圳市', district: '南山区', street: '深南大道', street_number: '1号' },
    });
    expect(geo).not.toBeNull();
    expect(geo?.latitude).toBeCloseTo(22.5431, 4);
    expect(geo?.longitude).toBeCloseTo(114.0579, 4);
    expect(geo?.street).toBe('深南大道1号');
    expect(geo?.poiName).toBe('腾讯大厦');
  });
});

describe('searchAddresses', () => {
  it('uses Nominatim by default and normalizes items', async () => {
    const fetchImpl = fetchReturning([
      { lat: '39.98', lon: '116.31', display_name: '测试点', address: { state: '北京市', city: '北京市', city_district: '海淀区' } },
    ]);
    const outcome = await searchAddresses({ query: '中关村', city: '北京市', fetchImpl });
    expect(outcome.source).toBe('nominatim');
    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0].city).toBe('北京市');
    const calledUrl = (fetchImpl as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(calledUrl).toContain('nominatim.openstreetmap.org');
    expect(calledUrl).toContain('q=%E5%8C%97%E4%BA%AC%E5%B8%82+%E4%B8%AD%E5%85%B3%E6%9D%91');
  });

  it('uses AMap when amapKey configured and unwraps geocodes', async () => {
    const [gLat, gLng] = wgs84ToGcj02(30.2741, 120.1551);
    const fetchImpl = fetchReturning({
      status: '1',
      geocodes: [{ location: `${gLng},${gLat}`, province: '浙江省', city: '杭州市', district: '西湖区', street: '文三路', formatted_address: '浙江省杭州市西湖区文三路' }],
    });
    const outcome = await searchAddresses({ query: '文三路', city: '杭州市', config: { amapKey: 'k' }, fetchImpl });
    expect(outcome.source).toBe('amap');
    expect(outcome.items[0].latitude).toBeCloseTo(30.2741, 4);
    const calledUrl = (fetchImpl as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(calledUrl).toContain('restapi.amap.com');
    expect(calledUrl).toContain('key=k');
  });

  it('throws INVALID_INPUT for a too-short query without hitting the network', async () => {
    const fetchImpl = vi.fn() as unknown as FetchLike;
    await expect(searchAddresses({ query: 'a', fetchImpl })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(0);
  });

  it('throws GEO_UNAVAILABLE when provider returns non-ok HTTP', async () => {
    const fetchImpl = fetchReturning({}, 500);
    await expect(searchAddresses({ query: '中关村', fetchImpl })).rejects.toBeInstanceOf(GeocodeError);
    await expect(searchAddresses({ query: '中关村', fetchImpl })).rejects.toMatchObject({ code: 'GEO_UNAVAILABLE' });
  });

  it('throws GEO_UNAVAILABLE on provider business error status', async () => {
    const fetchImpl = fetchReturning({ status: '0', geocodes: [] });
    await expect(searchAddresses({ query: '中关村', config: { amapKey: 'k' }, fetchImpl })).rejects.toMatchObject({
      code: 'GEO_UNAVAILABLE',
    });
  });

  it('throws GEO_TIMEOUT when the request hangs past the timeout', async () => {
    const fetchImpl = hangingFetch();
    await expect(searchAddresses({ query: '中关村', fetchImpl, timeoutMs: 10 })).rejects.toMatchObject({ code: 'GEO_TIMEOUT' });
  });
});

describe('reverseGeocode', () => {
  it('returns WGS84 coordinates for the input regardless of AMap GCJ reply', async () => {
    const fetchImpl = fetchReturning({
      status: '1',
      regeocode: {
        formatted_address: '北京市海淀区中关村',
        addressComponent: { province: '北京市', city: '北京市', district: '海淀区', streetNumber: { street: '中关村大街', number: '1号' } },
      },
    });
    const outcome = await reverseGeocode({ latitude: 39.9834, longitude: 116.3184, config: { amapKey: 'k' }, fetchImpl });
    expect(outcome.result.latitude).toBe(39.9834);
    expect(outcome.result.longitude).toBe(116.3184);
    const calledUrl = (fetchImpl as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    // Outbound AMap request must carry GCJ-projected coordinates, not raw WGS.
    const [gLat, gLng] = wgs84ToGcj02(39.9834, 116.3184);
    expect(decodeURIComponent(calledUrl)).toContain(`${gLng.toFixed(6)},${gLat.toFixed(6)}`);
  });

  it('uses local fallback (approximate) when provider fails and localLookup matches', async () => {
    const fetchImpl = fetchReturning({}, 500);
    const outcome = await reverseGeocode({
      latitude: 22.5431,
      longitude: 114.0579,
      fetchImpl,
      localLookup: () => ({ country: '中国', province: '广东省', city: '深圳市', district: '南山区' }),
    });
    expect(outcome.approximate).toBe(true);
    expect(outcome.source).toBe('local-fallback');
    expect(outcome.result.city).toBe('深圳市');
    expect(outcome.result.latitude).toBe(22.5431);
  });

  it('returns coordinate fallback so a seed coordinate is never presented as real', async () => {
    const fetchImpl = fetchReturning({ error: 'not found' });
    const outcome = await reverseGeocode({ latitude: 39.9834, longitude: 116.3184, fetchImpl });
    expect(outcome.approximate).toBe(true);
    expect(outcome.source).toBe('coordinate-fallback');
  });

  it('rejects invalid coordinates', async () => {
    const fetchImpl = vi.fn() as unknown as FetchLike;
    await expect(reverseGeocode({ latitude: 999, longitude: 0, fetchImpl })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
