import { Prisma } from "@prisma/client";
import { serviceAddressInputSchema, serviceAddressUpdateSchema, serviceDistrictSchema, type ServiceAddressView } from "@/lib/contracts/service-address";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";

type Db = typeof prisma | Prisma.TransactionClient;
type AddressRow = Awaited<ReturnType<typeof prisma.serviceAddress.findFirstOrThrow>>;

export const districtCentres: Record<(typeof serviceDistrictSchema.options)[number], { latitude: number; longitude: number }> = {
  海淀区: { latitude: 39.983, longitude: 116.307 },
  朝阳区: { latitude: 39.93, longitude: 116.45 },
};

export function addressReference(id: string) { return `address:${id}`; }
export function addressIdFromReference(ref: string | null | undefined) {
  return ref?.startsWith("address:") ? ref.slice("address:".length) : null;
}

function view(row: AddressRow): ServiceAddressView {
  return {
    id: row.id, label: row.label as ServiceAddressView["label"], city: "北京市",
    district: row.district as ServiceAddressView["district"], detail: row.detail,
    isDefault: row.isDefault, lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listServiceAddresses(ownerId: string, db: Db = prisma): Promise<ServiceAddressView[]> {
  const rows = await db.serviceAddress.findMany({ where: { ownerId }, orderBy: [{ isDefault: "desc" }, { lastUsedAt: "desc" }, { updatedAt: "desc" }] });
  return rows.map(view);
}

export async function readOwnedServiceAddress(ownerId: string, addressId: string, db: Db = prisma) {
  const row = await db.serviceAddress.findFirst({ where: { id: addressId, ownerId } });
  if (!row) throw new OrderError("NOT_FOUND", "服务地址不存在或不可访问");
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
    const first = await tx.serviceAddress.count({ where: { ownerId } }) === 0;
    const isDefault = input.isDefault || first;
    if (isDefault) await tx.serviceAddress.updateMany({ where: { ownerId, isDefault: true }, data: { isDefault: false } });
    const row = await tx.serviceAddress.create({ data: { ownerId, label: input.label, district: input.district, detail: input.detail, isDefault } });
    await tx.auditLog.create({ data: { actorId: ownerId, action: "service_address_created", resourceType: "ServiceAddress", resourceId: row.id, metadata: { district: row.district } } });
    return view(row);
  });
}

export async function updateServiceAddress(ownerId: string, addressId: string, raw: unknown, db: typeof prisma = prisma) {
  const input = serviceAddressUpdateSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await lockOwner(tx, ownerId);
    const existing = await readOwnedServiceAddress(ownerId, addressId, tx);
    if (input.isDefault) await tx.serviceAddress.updateMany({ where: { ownerId, isDefault: true, id: { not: addressId } }, data: { isDefault: false } });
    const row = await tx.serviceAddress.update({ where: { id: existing.id }, data: input });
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
      const next = await tx.serviceAddress.findFirst({ where: { ownerId }, orderBy: [{ lastUsedAt: "desc" }, { updatedAt: "desc" }] });
      if (next) await tx.serviceAddress.update({ where: { id: next.id }, data: { isDefault: true } });
    }
    await tx.auditLog.create({ data: { actorId: ownerId, action: "service_address_deleted", resourceType: "ServiceAddress", resourceId: existing.id } });
    return { deleted: true };
  });
}

export async function markServiceAddressUsed(ownerId: string, addressId: string, db: Db = prisma) {
  await readOwnedServiceAddress(ownerId, addressId, db);
  await db.serviceAddress.update({ where: { id: addressId }, data: { lastUsedAt: new Date() } });
}
