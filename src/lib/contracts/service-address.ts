import { z } from "zod";

/** 目前开放的服务城市：北京市，全部 16 个区。手机端页面共用 public/pet-world-districts.js，两处必须一致（有测试核对）。 */
export const serviceDistricts = ["东城区", "西城区", "朝阳区", "丰台区", "石景山区", "海淀区", "门头沟区", "房山区", "通州区", "顺义区", "昌平区", "大兴区", "怀柔区", "平谷区", "密云区", "延庆区"] as const;
export const serviceDistrictSchema = z.enum(serviceDistricts);
/** 预设「家 / 公司 / 其他」，也可自定义短标签（如父母家）。 */
export const serviceAddressLabelSchema = z.string().trim().min(1).max(12);
const region = (max = 40) => z.string().trim().min(1).max(max);
/** 地址：国家、省、市、区 + 详细地址。旧客户端只传 district 时默认是北京市。坐标成对出现或都不填。 */
export const serviceAddressBaseSchema = z.object({
  label: serviceAddressLabelSchema,
  country: region().default("中国"),
  province: region().optional(),
  city: region().default("北京市"),
  district: region(),
  detail: z.string().trim().min(5, "请填写楼栋、单元及门牌等详细地址").max(160),
  isDefault: z.boolean().default(false),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  locationSource: z.enum(["DEVICE", "ESTIMATE"]).optional(),
}).strict();
const coordinatesTogether = (value: { latitude?: number; longitude?: number }) => (value.latitude === undefined) === (value.longitude === undefined);
export const serviceAddressInputSchema = serviceAddressBaseSchema.refine(coordinatesTogether, "经纬度需要一并提供");
export const serviceAddressUpdateSchema = serviceAddressBaseSchema.partial().refine(coordinatesTogether, "经纬度需要一并提供").refine(
  (value) => Object.keys(value).length > 0, "请至少修改一项地址信息",
);
export const serviceAddressSelectionSchema = z.object({ addressId: z.string().min(1).max(200) }).strict();
export const serviceAddressViewSchema = serviceAddressBaseSchema.extend({
  id: z.string().min(1),
  province: z.string().nullable(),
  latitude: z.number().nullable(), longitude: z.number().nullable(),
  locationSource: z.enum(["DEVICE", "ESTIMATE"]).nullable(),
  lastUsedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
}).strict();
/** 各区中心点（P0 不接地图和地址解析服务，距离与报价按区中心估算）。浏览器定位只用来判断落在哪个区，不保存坐标。 */
export const serviceDistrictCentres: Record<z.infer<typeof serviceDistrictSchema>, { latitude: number; longitude: number }> = {
  东城区: { latitude: 39.9288, longitude: 116.416 }, 西城区: { latitude: 39.9123, longitude: 116.366 },
  朝阳区: { latitude: 39.93, longitude: 116.45 }, 丰台区: { latitude: 39.8585, longitude: 116.287 },
  石景山区: { latitude: 39.906, longitude: 116.223 }, 海淀区: { latitude: 39.983, longitude: 116.307 },
  门头沟区: { latitude: 39.94, longitude: 116.101 }, 房山区: { latitude: 39.748, longitude: 116.143 },
  通州区: { latitude: 39.91, longitude: 116.657 }, 顺义区: { latitude: 40.13, longitude: 116.654 },
  昌平区: { latitude: 40.22, longitude: 116.231 }, 大兴区: { latitude: 39.726, longitude: 116.341 },
  怀柔区: { latitude: 40.316, longitude: 116.632 }, 平谷区: { latitude: 40.14, longitude: 117.121 },
  密云区: { latitude: 40.377, longitude: 116.843 }, 延庆区: { latitude: 40.456, longitude: 115.974 },
};
export const CURRENT_LOCATION_DETAIL = "当前位置（浏览器定位）";
/** 北京市大致范围；范围外的定位不属于目前开放的服务城市。 */
const BEIJING_BOX = { south: 39.4, north: 41.1, west: 115.4, east: 117.6 };
/** 按定位找最近的区中心。区的真实边界不规则，边界附近可能判错，所以生成的地址可以再改选区。 */
export function nearestServiceDistrict(latitude: number, longitude: number): z.infer<typeof serviceDistrictSchema> | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < BEIJING_BOX.south || latitude > BEIJING_BOX.north || longitude < BEIJING_BOX.west || longitude > BEIJING_BOX.east) return null;
  const rad = (value: number) => value * Math.PI / 180;
  let best: { district: z.infer<typeof serviceDistrictSchema>; km: number } | null = null;
  for (const district of serviceDistricts) {
    const centre = serviceDistrictCentres[district];
    const a = Math.sin(rad(centre.latitude - latitude) / 2) ** 2 + Math.cos(rad(latitude)) * Math.cos(rad(centre.latitude)) * Math.sin(rad(centre.longitude - longitude) / 2) ** 2;
    const km = 6371 * 2 * Math.asin(Math.sqrt(a));
    if (!best || km < best.km) best = { district, km };
  }
  return best?.district ?? null;
}
export type ServiceAddressInput = z.input<typeof serviceAddressInputSchema>;
export type ServiceAddressView = z.infer<typeof serviceAddressViewSchema>;
