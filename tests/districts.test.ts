import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { serviceAddressInputSchema } from "@/lib/contracts/service-address";
import { areaCentre, beijingDistricts, nearestPlace, placeCentre, regionCountries, regionProvinces } from "@/lib/regions";
import { providerServesArea } from "@/server/orders/area";

const require = createRequire(import.meta.url);
const Districts = require("../public/pet-world-districts.js") as {
  load: (data: unknown) => unknown; countryOptions: (selected?: string) => string; provinceOptions: (selected?: string) => string; cityOptions: (province: string, selected?: string) => string;
  districtOptions: (province: string, city: string, selected?: string) => string; hasDistrictList: (province: string, city: string) => boolean;
  centre: (place: Record<string, string>) => [number, number] | null; nearest: (lat: number, lon: number) => { country: string; province: string | null; city: string | null; district: string | null; precision: string } | null;
  areaSuggestions: () => string[];
};
Districts.load(JSON.parse(readFileSync("public/regions.json", "utf8")));

describe("服务地区：全国与全球", () => {
  it("收录全球近 190 个国家和地区、34 个中国省级行政区，北京有 16 个区", () => {
    expect(regionCountries.length).toBeGreaterThan(180);
    expect(new Set(regionCountries.map((item) => item.code)).size).toBe(regionCountries.length);
    expect(regionProvinces).toHaveLength(34);
    expect(beijingDistricts).toHaveLength(16);
    expect(regionCountries.map((item) => item.name)).toEqual(expect.arrayContaining(["中国", "日本", "美国", "英国", "法国", "澳大利亚", "巴西", "南非"]));
  });
  it("按区、市、省、国家名称取中心点；同名区按层级区分（长春也有朝阳区）", () => {
    expect(areaCentre("海淀区")).toEqual({ latitude: 39.983, longitude: 116.307 });
    expect(areaCentre("上海市")?.latitude).toBeCloseTo(31.23, 1);
    expect(areaCentre("日本")).toBeTruthy();
    expect(areaCentre("火星")).toBeUndefined();
    const beijing = placeCentre({ country: "中国", province: "北京市", city: "北京市", district: "朝阳区" })!;
    const changchun = placeCentre({ country: "中国", province: "吉林省", city: "长春市", district: "朝阳区" })!;
    expect(beijing.latitude).toBeCloseTo(39.93, 1); expect(changchun.latitude).toBeCloseTo(43.82, 1);
    expect(placeCentre({ country: "日本", city: "东京", district: "涩谷区" })).toBeTruthy(); // 国家级估算
    expect(placeCentre({ country: "火星", city: "奥林帕斯", district: "山" })).toBeUndefined();
  });
  it("按定位找最近的已收录地点：有区划的城市到区，其他到市，国外到国家", () => {
    expect(nearestPlace(39.98, 116.31)).toMatchObject({ precision: "DISTRICT", province: "北京市", district: "海淀区" });
    expect(nearestPlace(31.23, 121.47)).toMatchObject({ precision: "DISTRICT", province: "上海市", city: "上海市" });
    expect(nearestPlace(23.13, 113.26)).toMatchObject({ precision: "DISTRICT", city: "广州市" });
    expect(nearestPlace(22.657, 114.036)).toMatchObject({ precision: "DISTRICT", city: "深圳市", district: "龙华区" });
    expect(nearestPlace(35.68, 139.69)).toMatchObject({ precision: "COUNTRY", country: "日本" });
    expect(nearestPlace(Number.NaN, 0)).toBeNull();
  });
  it("手机端脚本与服务端结果一致", () => {
    for (const [lat, lon] of [[39.98, 116.31], [31.23, 121.47], [23.13, 113.26], [35.68, 139.69], [40.37, 116.84]] as Array<[number, number]>) {
      const server = nearestPlace(lat, lon)!; const phone = Districts.nearest(lat, lon)!;
      expect(phone).toMatchObject({ country: server.country, precision: server.precision });
      expect(phone.city ?? undefined).toBe(server.city); expect(phone.district ?? undefined).toBe(server.district);
    }
    const phoneCentre = Districts.centre({ country: "中国", province: "吉林省", city: "长春市", district: "朝阳区" })!;
    const serverCentre = placeCentre({ country: "中国", province: "吉林省", city: "长春市", district: "朝阳区" })!;
    expect(phoneCentre).toEqual([serverCentre.latitude, serverCentre.longitude]);
    expect(Districts.hasDistrictList("北京市", "北京市")).toBe(true);
    expect(Districts.hasDistrictList("上海市", "上海市")).toBe(true);
    expect(Districts.hasDistrictList("广东省", "深圳市")).toBe(true);
    expect(Districts.districtOptions("广东省", "深圳市", "龙华区")).toContain('value="龙华区" selected');
    expect(Districts.districtOptions("北京市", "北京市", "通州区")).toContain('value="通州区" selected');
    expect(Districts.cityOptions("广东省", "深圳市")).toContain("其他城市（手动填写）");
    expect(Districts.countryOptions().indexOf("中国")).toBeLessThan(Districts.countryOptions().indexOf("日本"));
    expect(Districts.areaSuggestions()).toEqual(expect.arrayContaining(["海淀区", "上海市", "广东省", "日本", "全国", "全球"]));
  });
  it("地址契约：旧客户端只传区仍按北京；国外地址可用；自定义标签与坐标成对", () => {
    const base = { label: "家", detail: "测试路 1 号院 2 单元" } as const;
    expect(serviceAddressInputSchema.parse({ ...base, district: "海淀区" })).toMatchObject({ country: "中国", city: "北京市" });
    expect(serviceAddressInputSchema.safeParse({ ...base, country: "日本", city: "东京", district: "涩谷区" }).success).toBe(true);
    expect(serviceAddressInputSchema.parse({ ...base, label: "父母家", district: "龙华区", province: "广东省", city: "深圳市" })).toMatchObject({ label: "父母家" });
    expect(serviceAddressInputSchema.safeParse({ ...base, district: "海淀区", latitude: 39.98 }).success).toBe(false);
    expect(serviceAddressInputSchema.safeParse({ ...base, district: "海淀区", latitude: 99, longitude: 116 }).success).toBe(false);
  });
});

describe("宠托师服务区域匹配：区、市、省、国家任一级对上即可", () => {
  const order = { district: "浦东新区", serviceAddressSnapshot: { country: "中国", province: "上海市", city: "上海市", district: "浦东新区" } };
  it("匹配规则", () => {
    expect(providerServesArea(["浦东新区"], order)).toBe(true);
    expect(providerServesArea(["上海市"], order)).toBe(true);
    expect(providerServesArea(["中国"], order)).toBe(true);
    expect(providerServesArea(["全球"], order)).toBe(true); expect(providerServesArea(["全国"], order)).toBe(true);
    expect(providerServesArea(["海淀区"], order)).toBe(false); expect(providerServesArea(["日本"], order)).toBe(false);
    expect(providerServesArea([], order)).toBe(true);                                   // 没声明区域不拦截
    expect(providerServesArea(["海淀区"], { district: null })).toBe(true);              // 订单没有地区信息不拦截
    expect(providerServesArea(["海淀区"], { district: "海淀区" })).toBe(true);           // 旧订单只有区名
  });
});
