import { Prisma } from "@prisma/client";
import { serviceAddressInputSchema, serviceAddressUpdateSchema, serviceDistrictCentres, type ServiceAddressView } from "@/lib/contracts/service-address";
import { placeCentre, type GeoPoint } from "@/lib/regions";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";
import {
  assertRuntimeAvailable,
  filterActiveIds,
  ManagedStateError,
} from "@/server/admin/managed-state";

type Db = typeof prisma | Prisma.TransactionClient;
type AddressRow = Awaited<ReturnType<typeof prisma.serviceAddress.findFirstOrThrow>>;

export const districtCentres = serviceDistrictCentres;

/** 地址的大致坐标：优先手机定位的坐标；否则按“区 → 市 → 省 → 国家”的顺序取中心点估算；都没有就拒绝，因为无法匹配服务方。 */
export function resolveAddressCoordinates(input: { country: string; province?: string | null; city: string; district: string; latitude?: number | null; longitude?: number | null; locationSource?: "DEVICE" | "ESTIMATE" | null }): { latitude: number; longitude: number; locationSource: "DEVICE" | "ESTIMATE" } {
  if (typeof input.latitude === "number" && typeof input.longitude === "number") return { latitude: input.latitude, longitude: input.longitude, locationSource: input.locationSource ?? "DEVICE" };
  const centre: GeoPoint | undefined = placeCentre(input);
  if (!centre) throw new OrderError("CONFLICT", "无法确定这个地区的大致位置：请用“使用当前位置”，或选择列表里已有的城市或国家");
  return { ...centre, locationSource: "ESTIMATE" };
}

export function addressReference(id: string) { return `address:${id}`; }
export function addressIdFromReference(ref: string | null | undefined) {
  return ref?.startsWith("address:") ? ref.slice("address:".length) : null;
}

function view(row: AddressRow): ServiceAddressView {
  return {
    id: row.id, label: row.label as ServiceAddressView["label"], country: row.country, province: row.province, city: row.city,
    district: row.district, detail: row.detail,
    latitude: row.latitude, longitude: row.longitude, locationSource: (row.locationSource as ServiceAddressView["locationSource"]) ?? null,
    isDefault: row.isDefault, lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Reusable address picker: archived and disabled addresses are hidden so a new
 * order cannot select stale data. Old orders retain their own snapshot so this
 * filter never affects historical order rendering.
 */
export async function listServiceAddresses(ownerId: string, db: Db = prisma): Promise<ServiceAddressView[]> {
  const rows = await db.serviceAddress.findMany({ where: { ownerId }, orderBy: [{ isDefault: "desc" }, { lastUsedAt: "desc" }, { updatedAt: "desc" }] });
  const ids = rows.map((r) => r.id);
  const { archivedIds, disabledIds } = await filterActiveIds("addresses", ids, db as unknown as Parameters<typeof filterActiveIds>[2]);
  const excluded = new Set([...archivedIds, ...disabledIds]);
  return rows.filter((row) => !excluded.has(row.id)).map(view);
}

/** Read any owned address while preserving archived state for historical reads (e.g. order snapshot link). */
export async function readOwnedServiceAddress(ownerId: string, addressId: string, db: Db = prisma) {
  const row = await db.serviceAddress.findFirst({ where: { id: addressId, ownerId } });
  if (!row) throw new OrderError("NOT_FOUND", "服务地址不存在或不可访问");
  return row;
}

/**
 * Rejects archived or disabled addresses before a new order selects them. Uses
 * the same state row that admin toggles so the guard is consistent. Callers
 * staging historical reads should use `readOwnedServiceAddress` directly.
 */
export async function assertAddressUsableForNewOrder(ownerId: string, addressId: string, db: Db = prisma): Promise<AddressRow> {
  const row = await readOwnedServiceAddress(ownerId, addressId, db);
  try {
    await assertRuntimeAvailable("addresses", row.id, {}, db as unknown as Parameters<typeof assertRuntimeAvailable>[3]);
  } catch (error) {
    if (error instanceof ManagedStateError) {
      if (error.code === "RECORD_ARCHIVED") throw new OrderError("CONFLICT", "该服务地址已归档，不能用于新订单，请重新选择或新建地址");
      if (error.code === "RECORD_DISABLED") throw new OrderError("CONFLICT", "该服务地址已停用，不能用于新订单，请重新选择或新建地址");
    }
    throw error;
  }
  return row;
}

async function lockOwner(tx: Prisma.TransactionClient, ownerId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "public"."User" WHERE "id" = ${ownerId} FOR UPDATE`;
  if (!rows.length) throw new OrderError("FORBIDDEN", "当前用户不可保存服务地址");
}

export async function createServiceAddress(ownerId: string, raw: unknown, db: typeof prisma = prisma) {
  const input = serviceAddressInputSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await lockOwner(tx, ownerId);
    const first = (await listServiceAddresses(ownerId, tx)).length === 0;
    const isDefault = input.isDefault || first;
    if (isDefault) await tx.serviceAddress.updateMany({ where: { ownerId, isDefault: true }, data: { isDefault: false } });
    const place = resolveAddressCoordinates(input);
    const row = await tx.serviceAddress.create({ data: { ownerId, label: input.label, country: input.country, province: input.province ?? (input.city === "北京市" ? "北京市" : null), city: input.city, district: input.district, detail: input.detail, isDefault, ...place } });
    await tx.auditLog.create({ data: { actorId: ownerId, action: "service_address_created", resourceType: "ServiceAddress", resourceId: row.id, metadata: { district: row.district } } });
    return view(row);
  });
}

export async function updateServiceAddress(ownerId: string, addressId: string, raw: unknown, db: typeof prisma = prisma) {
  const input = serviceAddressUpdateSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await lockOwner(tx, ownerId);
    const existing = await assertAddressUsableForNewOrder(ownerId, addressId, tx);
    if (input.isDefault) await tx.serviceAddress.updateMany({ where: { ownerId, isDefault: true, id: { not: addressId } }, data: { isDefault: false } });
    // 改了地区但没给坐标：按新地区重新估算，避免坐标还停在旧地区
    const regionChanged = ["country", "province", "city", "district"].some((key) => key in input);
    const place = input.latitude !== undefined || regionChanged
      ? resolveAddressCoordinates({ country: input.country ?? existing.country, province: input.province ?? existing.province, city: input.city ?? existing.city, district: input.district ?? existing.district, latitude: input.latitude ?? (regionChanged ? null : existing.latitude), longitude: input.longitude ?? (regionChanged ? null : existing.longitude), locationSource: input.locationSource ?? (regionChanged && input.latitude === undefined ? null : (existing.locationSource as "DEVICE" | "ESTIMATE" | null)) })
      : {};
    const row = await tx.serviceAddress.update({ where: { id: existing.id }, data: { ...input, ...place } });
    await tx.auditLog.create({ data: { actorId: ownerId, action: "service_address_updated", resourceType: "ServiceAddress", resourceId: row.id, metadata: { fields: Object.keys(input) } } });
    return view(row);
  });
}

export async function deleteServiceAddress(ownerId: string, addressId: string, db: typeof prisma = prisma) {
  return db.$transaction(async (tx) => {
    await lockOwner(tx, ownerId);
    const existing = await readOwnedServiceAddress(ownerId, addressId, tx);
    await tx.serviceAddress.delete({ where: { id: existing.id } });
    if (existing.isDefault) {
      const next = (await listServiceAddresses(ownerId, tx))[0];
      if (next) await tx.serviceAddress.update({ where: { id: next.id }, data: { isDefault: true } });
    }
    await tx.auditLog.create({ data: { actorId: ownerId, action: "service_address_deleted", resourceType: "ServiceAddress", resourceId: existing.id } });
    return { deleted: true };
  });
}

export async function markServiceAddressUsed(ownerId: string, addressId: string, db: Db = prisma) {
  await assertAddressUsableForNewOrder(ownerId, addressId, db);
  await db.serviceAddress.update({ where: { id: addressId }, data: { lastUsedAt: new Date() } });
}
