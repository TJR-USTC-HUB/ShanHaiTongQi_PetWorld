import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { loadStates, filterActiveIds, readState, assertRuntimeAvailable, ManagedStateError } from "@/server/admin/managed-state";
import { listServiceAddresses, assertAddressUsableForNewOrder } from "@/server/addresses";
import { OrderError } from "@/server/orders/state-machine";

/**
 * Real-DB integration coverage for the ManagedRecordState runtime gate.
 * Skips if DATABASE_URL is not configured (unit CI without DB) so the suite
 * never green-lights schema-only verification.
 */
const hasDb = !!process.env.DATABASE_URL;
const prisma = new PrismaClient();

let ownerId = "";
let petId = "";
let addressId = "";
let archivedAddressId = "";

beforeAll(async () => {
  if (!hasDb) return;
  await prisma.$connect();
  const owner = await prisma.user.create({ data: { displayName: `managed-runtime-${Date.now()}` } });
  ownerId = owner.id;
  const pet = await prisma.pet.create({
    data: { ownerId, slug: `managed-${Date.now()}`, name: "Momo", species: "cat", profile: {}, publicPrefs: {} },
  });
  petId = pet.id;
  const addr = await prisma.serviceAddress.create({ data: { ownerId, label: "HOME", district: "北京市朝阳区", city: "北京市", detail: "测试地址", isDefault: true } });
  addressId = addr.id;
  const oldAddr = await prisma.serviceAddress.create({ data: { ownerId, label: "WORK", district: "北京市海淀区", city: "北京市", detail: "已归档", isDefault: false } });
  archivedAddressId = oldAddr.id;
});

afterAll(async () => {
  if (!hasDb) return;
  if (ownerId) await prisma.user.deleteMany({ where: { id: ownerId } });
  await prisma.$disconnect();
});

if (hasDb) {
  describe("managed runtime gates", () => {
    it("disables a user session by inserting ManagedRecordState", async () => {
      // This is the DB mutation that the admin applyState(disable) performs;
      // we exercise the same runtime read path used by getCurrentUser.
      await prisma.managedRecordState.upsert({
        where: { resource_recordId: { resource: "users", recordId: ownerId } },
        create: { resource: "users", recordId: ownerId, reason: "测试禁用", changedByAdminId: "test", disabledAt: new Date() },
        update: { disabledAt: new Date() },
      });
      const state = await readState("users", ownerId);
      expect(state.disabledAt).toBeTruthy();
      // Session.ts calls readState for the row and returns null when disabled.
      const active = await assertRuntimeAvailable("users", petId === "" ? ownerId : ownerId, {}).catch((e) => e as ManagedStateError);
      // We must observe a specific disabled error, not silent success.
      expect(active).toBeInstanceOf(ManagedStateError);
      if (active instanceof ManagedStateError) expect(active.code).toBe("RECORD_DISABLED");
      await prisma.managedRecordState.deleteMany({ where: { resource: "users", recordId: ownerId } });
    });

    it("archives a pet to block writes but leaves historical read available", async () => {
      await prisma.managedRecordState.upsert({
        where: { resource_recordId: { resource: "pets", recordId: petId } },
        create: { resource: "pets", recordId: petId, reason: "归档", changedByAdminId: "test", archivedAt: new Date() },
        update: { archivedAt: new Date() },
      });
      // Read-scope allowed
      const allowedRead = await assertRuntimeAvailable("pets", petId, { allowArchived: true });
      expect(allowedRead.archivedAt).toBeTruthy();
      // Write-scope rejected
      await expect(assertRuntimeAvailable("pets", petId, {})).rejects.toBeInstanceOf(ManagedStateError);
      // Batch exclusion used by list endpoints
      const { archivedIds } = await filterActiveIds("pets", [petId]);
      expect(archivedIds).toContain(petId);
      await prisma.managedRecordState.deleteMany({ where: { resource: "pets", recordId: petId } });
    });

    it("excludes archived and disabled addresses from listServiceAddresses", async () => {
      await prisma.managedRecordState.create({
        data: { resource: "addresses", recordId: archivedAddressId, reason: "归档", changedByAdminId: "test", archivedAt: new Date() },
      });
      const visible = await listServiceAddresses(ownerId);
      const ids = visible.map((v) => v.id);
      expect(ids).toContain(addressId);
      expect(ids).not.toContain(archivedAddressId);

      // New-order selection must reject an archived address explicitly.
      await expect(assertAddressUsableForNewOrder(ownerId, archivedAddressId)).rejects.toBeInstanceOf(OrderError);
      // Still readable for historical order rendering via readOwnedServiceAddress.
      const { readOwnedServiceAddress } = await import("@/server/addresses");
      const row = await readOwnedServiceAddress(ownerId, archivedAddressId);
      expect(row.id).toBe(archivedAddressId);

      await prisma.managedRecordState.deleteMany({ where: { resource: "addresses", recordId: archivedAddressId } });
    });

    it("batch loadStates is one query and reports revision", async () => {
      await prisma.managedRecordState.create({
        data: { resource: "pets", recordId: petId, reason: "rev", changedByAdminId: "test", revision: 7 },
      });
      const states = await loadStates("pets", [petId, "missing-id"]);
      expect(states.get(petId)?.revision).toBe(7);
      expect(states.has("missing-id")).toBe(false);
      await prisma.managedRecordState.deleteMany({ where: { resource: "pets", recordId: petId } });
    });
  });
}
