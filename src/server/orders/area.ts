/**
 * 订单所在地区与宠托师服务区域的匹配。宠托师可以填区、市、省或国家（也可以填“全国”“全球”）；
 * 订单地址带国家、省、市、区，任何一级对上就算在服务区域内。距离和服务半径仍由坐标判断。
 */
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

export function orderAreaNames(order: { district: string | null; serviceAddressSnapshot?: unknown }): string[] {
  const snapshot = record(order.serviceAddressSnapshot);
  return [order.district, snapshot.district, snapshot.city, snapshot.province, snapshot.country]
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

/** 宠托师没声明区域，或订单没有地区信息，都不拦截（与原来的规则一致）。 */
export function providerServesArea(providerAreas: readonly string[], order: { district: string | null; serviceAddressSnapshot?: unknown }): boolean {
  if (!providerAreas.length) return true;
  const names = orderAreaNames(order);
  if (!names.length) return true;
  return providerAreas.some((area) => {
    const token = area.trim().split("·")[0] || area.trim();
    return token === "全国" || token === "全球" || names.includes(token) || names.includes(area.trim());
  });
}
