import data from "../../public/regions.json";

/**
 * 全球服务地区：国家 → （中国）省 → 市 → （北京）区。数据来自 public/regions.json（手机端页面也读这份）。
 * 坐标是近似中心点（城市中心/首都/国家中心），只用于估算距离、匹配服务方；精确位置请用手机定位。
 */
export type GeoPoint = { latitude: number; longitude: number };
type CityRow = { n: string; c: [number, number]; districts?: Array<{ n: string; c: [number, number] }> };
type ProvinceRow = { n: string; c: [number, number]; cities: CityRow[] };

const countries = data.countries as Array<[string, string, number, number]>;
const provinces = data.china as ProvinceRow[];
const point = (c: [number, number]): GeoPoint => ({ latitude: c[0], longitude: c[1] });

export const regionCountries = countries.map(([code, name, latitude, longitude]) => ({ code, name, latitude, longitude }));
export const regionProvinces = provinces;

/** 名称 → 中心点。优先级：北京的区 > 城市 > 省 > 国家（同名取先出现的，如“北京市”“吉林”）。 */
const index = new Map<string, GeoPoint>();
const put = (name: string, p: GeoPoint) => { if (!index.has(name)) index.set(name, p); };
for (const province of provinces) for (const city of province.cities) for (const district of city.districts ?? []) put(district.n, point(district.c));
for (const province of provinces) for (const city of province.cities) { put(city.n, point(city.c)); put(city.n.replace(/(市|地区|自治州)$/, ""), point(city.c)); }
for (const province of provinces) { put(province.n, point(province.c)); put(province.n.replace(/(省|市|自治区|特别行政区)$/, ""), point(province.c)); }
for (const [, name, latitude, longitude] of countries) put(name, { latitude, longitude });

/** 按名称（区、市、省或国家）取大致中心点；不认识返回 undefined。 */
export function areaCentre(name: string | null | undefined): GeoPoint | undefined {
  return name ? index.get(name.trim()) : undefined;
}

/** 北京各区（用于下拉）。 */
export const beijingDistricts = (provinces.find((item) => item.n === "北京市")?.cities[0]?.districts ?? []).map((item) => item.n);

const rad = (value: number) => value * Math.PI / 180;
export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export type NearestPlace = { country: string; province?: string; city?: string; district?: string; distanceKm: number; precision: "DISTRICT" | "CITY" | "COUNTRY" };
/**
 * 按定位找最近的已收录地点：北京范围内取最近的区；其他地方取 150 公里内最近的城市；
 * 再远只给最近的国家（粗略，国家边界附近可能判错），所以调用方应让用户确认或修改。
 */
export function nearestPlace(latitude: number, longitude: number): NearestPlace | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const here = { latitude, longitude };
  let best: NearestPlace | null = null;
  for (const province of provinces) for (const city of province.cities) {
    const targets = city.districts?.length ? city.districts.map((item) => ({ district: item.n, c: item.c })) : [{ district: undefined, c: city.c }];
    for (const target of targets) {
      const km = distanceKm(here, point(target.c));
      const limit = target.district ? 60 : 150;
      if (km <= limit && (!best || km < best.distanceKm)) best = { country: "中国", province: province.n, city: city.n, ...(target.district ? { district: target.district } : {}), distanceKm: km, precision: target.district ? "DISTRICT" : "CITY" };
    }
  }
  if (best) return best;
  let country: NearestPlace | null = null;
  for (const [, name, lat, lon] of countries) {
    const km = distanceKm(here, { latitude: lat, longitude: lon });
    if (!country || km < country.distanceKm) country = { country: name, distanceKm: km, precision: "COUNTRY" };
  }
  return country;
}

/**
 * 按“国家 → 省 → 市 → 区”的层级取中心点，避免重名（长春也有朝阳区）取到北京的区：
 * 只有省/市是北京时才查北京各区；否则按市、省、国家的顺序估算。
 */
export function placeCentre(place: { country?: string | null; province?: string | null; city?: string | null; district?: string | null }): GeoPoint | undefined {
  const inBeijing = place.city === "北京市" || place.province === "北京市";
  if (inBeijing) {
    const district = (provinces.find((item) => item.n === "北京市")?.cities[0]?.districts ?? []).find((item) => item.n === place.district);
    if (district) return point(district.c);
  }
  const province = provinces.find((item) => item.n === place.province);
  const city = (province?.cities ?? provinces.flatMap((item) => item.cities)).find((item) => item.n === place.city);
  if (city) return point(city.c);
  if (province) return point(province.c);
  const country = countries.find(([, name]) => name === place.country);
  if (country) return { latitude: country[2], longitude: country[3] };
  // 旧数据只有区名（都是北京）
  return place.district ? areaCentre(place.district) : undefined;
}
