// Pure coordinate utilities shared by browser and server.
// Canonical persisted value is always WGS84. GCJ02 is only used at map tile display boundaries.

export type LatLng = { latitude: number; longitude: number };

export type TileProvider = 'amap' | 'osm';

const A = 6378245.0;
const EE = 0.00669342162296594323;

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

/** WGS84 -> GCJ02 (AMap/Tencent coordinates). Returns input untouched outside China. */
export function wgs84ToGcj02(latitude: number, longitude: number): [number, number] {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [latitude, longitude];
  if (outOfChina(latitude, longitude)) return [latitude, longitude];
  const [dLat, dLng] = delta(latitude, longitude);
  return [latitude + dLat, longitude + dLng];
}

/** GCJ02 -> WGS84 using iterative inverse refinement (~cm accuracy). */
export function gcj02ToWgs84(latitude: number, longitude: number): [number, number] {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [latitude, longitude];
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

/**
 * Convert a WGS84 coordinate into the projection expected by the given tile provider.
 * Only AMap requires GCJ02; OSM and general WGS84 sources pass through unchanged.
 */
export function projectForTileProvider(provider: TileProvider, latitude: number, longitude: number): LatLng {
  if (provider === 'amap') {
    const [gLat, gLng] = wgs84ToGcj02(latitude, longitude);
    return { latitude: gLat, longitude: gLng };
  }
  return { latitude, longitude };
}

/**
 * Convert a tile-provider coordinate back to canonical WGS84.
 * Use this whenever reading a value derived from provider projection (e.g. after dragging).
 */
export function unprojectFromTileProvider(provider: TileProvider, latitude: number, longitude: number): LatLng {
  if (provider === 'amap') {
    const [wLat, wLng] = gcj02ToWgs84(latitude, longitude);
    return { latitude: wLat, longitude: wLng };
  }
  return { latitude, longitude };
}
