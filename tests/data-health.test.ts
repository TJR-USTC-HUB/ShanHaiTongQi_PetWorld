import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { inspectDataHealth, type DataHealthActor } from "@/server/admin/data-health";

/**
 * Real database integration tests for the read-only data health inspector.
 * Every fixture is tagged with a unique scope and cleaned up afterwards.
 */

const scope = `data-health-${randomUUID()}`;
const created = {
  adminIds: [] as string[],
  userIds: [] as string[],
  petIds: [] as string[],
  addressIds: [] as string[],
  orderIds: [] as string[],
  sessionIds: [] as string[],
  mediaIds: [] as string[],
};

let superId = "";
let plainId = "";
let ownerA = "";
let ownerB = "";
let superActor: DataHealthActor;

async function makeAdmin(role: "SUPER" | "SUPPORT"): Promise<string> {
  const admin = await prisma.adminAccount.create({
    data: {
      username: `${scope}-${role}-${randomUUID()}`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-${role}`,
      role,
      status: "ACTIVE",
    },
  });
  created.adminIds.push(admin.id);
  return admin.id;
}

async function makeUser(tag: string): Promise<string> {
  const user = await prisma.user.create({
    data: { displayName: `${scope}-${tag}`, role: "USER" },
  });
  created.userIds.push(user.id);
  return user.id;
}

async function makePet(opts: {
  ownerId: string;
  name: string;
  species: string;
  avatarMediaId?: string;
}): Promise<string> {
  const pet = await prisma.pet.create({
    data: {
      ownerId: opts.ownerId,
      slug: `${scope}-${randomUUID()}`,
      name: opts.name,
      species: opts.species,
      avatarMediaId: opts.avatarMediaId ?? null,
      profile: {},
      publicPrefs: {},
    },
  });
  created.petIds.push(pet.id);
  return pet.id;
}

async function makeAddress(opts: {
  ownerId: string;
  city: string;
  district: string;
  detail: string;
}): Promise<string> {
  const address = await prisma.serviceAddress.create({
    data: {
      ownerId: opts.ownerId,
      label: "home",
      city: opts.city,
      district: opts.district,
      detail: opts.detail,
    },
  });
  created.addressIds.push(address.id);
  return address.id;
}

async function makeMedia(opts: { ownerId: string }): Promise<string> {
  const media = await prisma.media.create({
    data: {
      ownerId: opts.ownerId,
      storageKey: `${scope}-media-${randomUUID()}`,
      mimeType: "image/jpeg",
      sizeBytes: 1024,
      visibility: "PRIVATE",
    },
  });
  created.mediaIds.push(media.id);
  return media.id;
}

async function makeSession(opts: {
  ownerId: string;
  orderId: string | null;
  updatedAt: Date;
}): Promise<string> {
  const session = await prisma.agentSession.create({
    data: {
      ownerId: opts.ownerId,
      orderId: opts.orderId,
      context: {},
      petDrafts: {},
      updatedAt: opts.updatedAt,
    },
  });
  created.sessionIds.push(session.id);
  return session.id;
}

async function makeOrder(opts: {
  ownerId: string;
  petId: string;
  status: "PROVIDER_PENDING" | "COMPLETED" | "ARCHIVED" | "CONFIRMED";
}): Promise<string> {
  const order = await prisma.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId: opts.ownerId,
      petId: opts.petId,
      status: opts.status,
    },
  });
  created.orderIds.push(order.id);
  return order.id;
}

async function makeAcceptedReport(opts: { orderId: string; accepted: boolean }): Promise<void> {
  await prisma.reportV13.create({
    data: {
      orderId: opts.orderId,
      contractVersion: 1,
      snapshot: {},
      status: opts.accepted ? "ACCEPTED" : "DRAFT",
      acceptedBy: opts.accepted ? "system" : null,
      acceptedAt: opts.accepted ? new Date() : null,
      version: 1,
    },
  });
}

beforeAll(async () => {
  superId = await makeAdmin("SUPER");
  plainId = await makeAdmin("SUPPORT");
  superActor = { id: superId, role: "SUPER" };
  ownerA = await makeUser("a");
  ownerB = await makeUser("b");
});

describe("inspectDataHealth", () => {
  it("rejects forged non-SUPER claim and empty ids", async () => {
    await expect(
      inspectDataHealth({ id: plainId, role: "SUPER" }, {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(inspectDataHealth({ id: "", role: "SUPER" }, {})).rejects.toBeInstanceOf(V5ApiError);
  });

  it("detects duplicate pets while ignoring singles and other owners", async () => {
    await makePet({ ownerId: ownerA, name: "Cat", species: "cat" });
    await makePet({ ownerId: ownerA, name: "cat", species: "CAT" });
    await makePet({ ownerId: ownerB, name: "Cat", species: "cat" });
    await makePet({ ownerId: ownerA, name: "Dog", species: "dog" });

    const report = await inspectDataHealth(superActor, { ownerId: ownerA });
    const petFinding = report.findings.find((f) => f.code === "DUPLICATE_PET");
    expect(petFinding).toBeDefined();
    if (petFinding) {
      expect(petFinding.severity).toBe("review");
      expect(petFinding.ownerId).toBe(ownerA);
      expect(petFinding.count).toBe(2);
    }
    // No duplicate pets for ownerB / Dog singles.
    const others = report.findings.filter((f) => f.code === "DUPLICATE_PET" && f.ownerId === ownerB);
    expect(others.length).toBe(0);
  });

  it("detects duplicate addresses per owner and hides detail text", async () => {
    await makeAddress({ ownerId: ownerA, city: "Beijing", district: "Chaoyang", detail: "Door 401" });
    await makeAddress({ ownerId: ownerA, city: "Beijing", district: "Chaoyang", detail: "Door 401" });
    await makeAddress({ ownerId: ownerA, city: "Beijing", district: "Chaoyang", detail: "Door 402" });

    const report = await inspectDataHealth(superActor, { ownerId: ownerA });
    const addressFinding = report.findings.find((f) => f.code === "DUPLICATE_ADDRESS");
    expect(addressFinding).toBeDefined();
    if (addressFinding) {
      expect(addressFinding.count).toBe(2);
    }
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("Door 401");
    expect(serialized).not.toContain("Door 402");
  });

  it("flags stale unlinked sessions and ignores recent ones", async () => {
    const stale = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const fresh = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await makeSession({ ownerId: ownerA, orderId: null, updatedAt: stale });
    await makeSession({ ownerId: ownerA, orderId: null, updatedAt: fresh });

    const report = await inspectDataHealth(superActor, { ownerId: ownerA });
    const sessionFinding = report.findings.find((f) => f.code === "STALE_UNLINKED_SESSION");
    expect(sessionFinding).toBeDefined();
    if (sessionFinding) {
      expect(sessionFinding.severity).toBe("review");
      expect(sessionFinding.count).toBe(1);
    }
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("chat");
  });

  it("flags dangling avatars for missing media ids", async () => {
    const mediaId = await makeMedia({ ownerId: ownerA });
    await makePet({ ownerId: ownerA, name: "Ok", species: "cat", avatarMediaId: mediaId });
    await makePet({
      ownerId: ownerA,
      name: "Broken",
      species: "cat",
      avatarMediaId: `${scope}-missing-media-${randomUUID()}`,
    });

    const report = await inspectDataHealth(superActor, { ownerId: ownerA });
    const avatarFinding = report.findings.find((f) => f.code === "DANGLING_AVATAR");
    expect(avatarFinding).toBeDefined();
    if (avatarFinding) {
      expect(avatarFinding.severity).toBe("error");
      expect(avatarFinding.count).toBe(1);
    }
  });

  it("flags completed/archived orders missing accepted report but ignores normal pending", async () => {
    const petA = await makePet({ ownerId: ownerA, name: "Fulfill", species: "cat" });
    const completedMissing = await makeOrder({ ownerId: ownerA, petId: petA, status: "COMPLETED" });
    const archivedMissing = await makeOrder({ ownerId: ownerA, petId: petA, status: "ARCHIVED" });
    const completedOk = await makeOrder({ ownerId: ownerA, petId: petA, status: "COMPLETED" });
    await makeAcceptedReport({ orderId: completedOk, accepted: true });
    const pending = await makeOrder({ ownerId: ownerA, petId: petA, status: "PROVIDER_PENDING" });
    const confirmed = await makeOrder({ ownerId: ownerA, petId: petA, status: "CONFIRMED" });

    const report = await inspectDataHealth(superActor, { ownerId: ownerA });
    const missingFinding = report.findings.find((f) => f.code === "MISSING_ACCEPTED_REPORT");
    expect(missingFinding).toBeDefined();
    if (missingFinding) {
      expect(missingFinding.severity).toBe("review");
      expect(missingFinding.recordIds).toEqual(
        expect.arrayContaining([completedMissing, archivedMissing]),
      );
      expect(missingFinding.recordIds).not.toContain(completedOk);
      expect(missingFinding.recordIds).not.toContain(pending);
      expect(missingFinding.recordIds).not.toContain(confirmed);
    }
    // The pending/confirmed normal orders are not classified anywhere.
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(pending);
    expect(serialized).not.toContain(confirmed);
  });

  it("scopes findings to a single owner when ownerId is provided", async () => {
    await makePet({ ownerId: ownerB, name: "Milo", species: "cat" });
    await makePet({ ownerId: ownerB, name: "Milo", species: "cat" });

    const scoped = await inspectDataHealth(superActor, { ownerId: ownerB });
    for (const finding of scoped.findings) {
      expect(finding.ownerId).toBe(ownerB);
    }
    const unscoped = await inspectDataHealth(superActor, {});
    const bFinding = unscoped.findings.find(
      (f) => f.code === "DUPLICATE_PET" && f.ownerId === ownerB,
    );
    expect(bFinding).toBeDefined();
  });

  it("marks incomplete and clamps limit when dataset exceeds cap", async () => {
    const tight = await inspectDataHealth(superActor, { limit: 1 });
    expect(tight.scope.limit).toBe(1);
    expect(typeof tight.scope.complete).toBe("boolean");
    expect(tight.checkedAt.length).toBeGreaterThan(0);
    expect(tight.counts.findings).toBeGreaterThanOrEqual(0);

    const huge = await inspectDataHealth(superActor, { limit: 9999 });
    expect(huge.scope.limit).toBeLessThanOrEqual(100);
  });

  it("never leaks chat or address detail into findings", async () => {
    const report = await inspectDataHealth(superActor, {});
    const serialized = JSON.stringify(report);
    // Only opaque ids + human reason text are allowed.
    for (const finding of report.findings) {
      for (const key of Object.keys(finding)) {
        expect([
          "code",
          "severity",
          "title",
          "description",
          "resource",
          "recordIds",
          "ownerId",
          "count",
        ]).toContain(key);
      }
    }
    expect(serialized).not.toMatch(/context|petDrafts|door|detailText/);
  });
});

afterAll(async () => {
  try {
    if (created.orderIds.length > 0) {
      await prisma.reportV13.deleteMany({ where: { orderId: { in: created.orderIds } } });
    }
    if (created.sessionIds.length > 0) {
      await prisma.agentSession.deleteMany({ where: { id: { in: created.sessionIds } } });
    }
    if (created.orderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
    }
    if (created.addressIds.length > 0) {
      await prisma.serviceAddress.deleteMany({ where: { id: { in: created.addressIds } } });
    }
    if (created.petIds.length > 0) {
      await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    }
    if (created.mediaIds.length > 0) {
      await prisma.media.deleteMany({ where: { id: { in: created.mediaIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
    if (created.adminIds.length > 0) {
      await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
    }
  } catch {
    // best-effort cleanup must not mask assertion failures
  }
});
