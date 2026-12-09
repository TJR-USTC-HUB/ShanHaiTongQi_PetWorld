import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  assertBookableProvider,
  getProviderDetails,
  listBookableProviders,
  listListedProviders,
  ProviderError,
  type ProviderCard,
} from "@/server/providers";

/**
 * Real PostgreSQL integration coverage: admin ManagedRecordState archive/disable
 * must suppress a listed, approved, bound provider from `listListedProviders`
 * and `getProviderDetails`, reject `assertBookableProvider`, and restore must
 * make the provider visible and bookable again.
 *
 * No mocks and no mirror helpers: assertions call the same exported services
 * the app uses at runtime.
 *
 * Isolation: a scope tag prefixes every fixture. Cleanup deletes only ids this
 * file created (managed states, provider profiles, users). Shared tables are
 * never truncated and unrelated rows are untouched.
 */

const scope = `provider-managed-${randomUUID()}`;

const created: {
  userIds: string[];
  providerIds: string[];
  states: Array<{ resource: string; recordId: string }>;
} = { userIds: [], providerIds: [], states: [] };

let ownerUserId = "";
let providerUserId = "";
let providerId = "";

/** Unique district marker so list filters never collide with seeded data. */
const uniqueDistrict = `测试区-${scope}`;

const profileData = () => ({
  type: "individual" as const,
  status: "approved" as const,
  bio: `集成的上门喂养宠托师 ${scope}`,
  priceText: "每次 80 元",
  serviceTypes: ["PET_HOME_VISIT"],
  species: ["猫"],
  districts: ["海淀区", uniqueDistrict],
  isListed: true,
});

async function trackState(recordId: string) {
  if (!created.states.some((s) => s.resource === "providers" && s.recordId === recordId)) {
    created.states.push({ resource: "providers", recordId });
  }
}

async function setManagedState(recordId: string, input: { archivedAt?: Date | null; disabledAt?: Date | null }) {
  await prisma.managedRecordState.upsert({
    where: { resource_recordId: { resource: "providers", recordId } },
    create: {
      resource: "providers",
      recordId,
      reason: "provider 运行时门禁集成测试",
      changedByAdminId: "test",
      archivedAt: input.archivedAt ?? null,
      disabledAt: input.disabledAt ?? null,
    },
    update: {
      archivedAt: input.archivedAt ?? null,
      disabledAt: input.disabledAt ?? null,
      revision: { increment: 1 },
    },
  });
  await trackState(recordId);
}

beforeAll(async () => {
  const owner = await prisma.user.create({
    data: { displayName: `${scope}-owner`, demoKey: `${scope}-owner-${randomUUID()}` },
  });
  created.userIds.push(owner.id);
  ownerUserId = owner.id;

  const providerUser = await prisma.user.create({
    data: { displayName: `${scope}-provider`, demoKey: `${scope}-provider-${randomUUID()}` },
  });
  created.userIds.push(providerUser.id);
  providerUserId = providerUser.id;

  const profile = await prisma.providerProfile.create({
    data: { userId: providerUserId, ...profileData() },
  });
  created.providerIds.push(profile.id);
  providerId = profile.id;
});

afterAll(async () => {
  try {
    if (created.states.length > 0) {
      for (const s of created.states) {
        await prisma.managedRecordState.deleteMany({ where: { resource: s.resource, recordId: s.recordId } });
      }
    }
    if (created.providerIds.length > 0) {
      await prisma.providerProfile.deleteMany({ where: { id: { in: created.providerIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
  } catch {
    // cleanup is best-effort and never hides a test failure
  }
});

describe("服务方运行时门禁：真实数据库集成", () => {
  afterAll(async () => {
    // Reset shared fixtures so later files are not influenced by this suite.
    await prisma.managedRecordState.deleteMany({ where: { resource: "providers", recordId: providerId } });
    created.states = created.states.filter((s) => s.recordId !== providerId);
    await prisma.providerProfile.update({
      where: { id: providerId },
      data: { status: "approved", isListed: true },
    });
  });

  it("已绑定、已上架、审核通过的服务方在目录、详情与预约中可见", async () => {
    const listed = await listListedProviders({ district: uniqueDistrict });
    const listedIds = listed.map((p: ProviderCard) => p.id);
    expect(listedIds).toContain(providerId);
    expect(listed.find((p) => p.id === providerId)?.hasBookingAccount).toBe(true);

    const bookable = await listBookableProviders({ district: uniqueDistrict });
    expect(bookable.map((p) => p.id)).toContain(providerId);

    const detail = await getProviderDetails(providerId);
    expect(detail).not.toBeNull();
    expect(detail?.id).toBe(providerId);
    expect(detail?.hasBookingAccount).toBe(true);

    const profile = await assertBookableProvider(providerId);
    expect(profile.id).toBe(providerId);
    expect(profile.userId).toBe(providerUserId);
  });

  it("管理员归档后目录、详情隐藏且预约被拒绝，恢复后重新可见", async () => {
    await setManagedState(providerId, { archivedAt: new Date() });

    const listed = await listListedProviders({ district: uniqueDistrict });
    expect(listed.map((p) => p.id)).not.toContain(providerId);

    const bookable = await listBookableProviders({ district: uniqueDistrict });
    expect(bookable.map((p) => p.id)).not.toContain(providerId);

    const detail = await getProviderDetails(providerId);
    expect(detail).toBeNull();

    const rejection = await assertBookableProvider(providerId).catch((e: unknown) => e);
    expect(rejection).toBeInstanceOf(ProviderError);
    if (rejection instanceof ProviderError) {
      expect(rejection.code).toBe("FORBIDDEN");
    }

    await setManagedState(providerId, { archivedAt: null });

    const restoredListed = await listListedProviders({ district: uniqueDistrict });
    expect(restoredListed.map((p) => p.id)).toContain(providerId);
    expect((await getProviderDetails(providerId))?.id).toBe(providerId);
    expect((await assertBookableProvider(providerId)).id).toBe(providerId);
  });

  it("管理员禁用后同样抑制可见性并拒绝预约，恢复后重新可见", async () => {
    await setManagedState(providerId, { disabledAt: new Date() });

    expect((await listListedProviders({ district: uniqueDistrict })).map((p) => p.id)).not.toContain(providerId);
    expect((await listBookableProviders({ district: uniqueDistrict })).map((p) => p.id)).not.toContain(providerId);
    expect(await getProviderDetails(providerId)).toBeNull();

    await expect(assertBookableProvider(providerId)).rejects.toMatchObject({ code: "FORBIDDEN" });

    await setManagedState(providerId, { disabledAt: null });

    expect((await listListedProviders({ district: uniqueDistrict })).map((p) => p.id)).toContain(providerId);
    expect(await getProviderDetails(providerId)).not.toBeNull();
    await expect(assertBookableProvider(providerId)).resolves.toMatchObject({ id: providerId });
  });

  it("未绑定用户的服务方即使在目录中也不会出现在可预约列表", async () => {
    const unbound = await prisma.providerProfile.create({
      data: { userId: null, ...profileData(), districts: [uniqueDistrict] },
    });
    created.providerIds.push(unbound.id);

    const listed = await listListedProviders({ district: uniqueDistrict });
    expect(listed.map((p) => p.id)).toContain(unbound.id);

    const bookable = await listBookableProviders({ district: uniqueDistrict });
    expect(bookable.map((p) => p.id)).not.toContain(unbound.id);

    await expect(assertBookableProvider(unbound.id)).rejects.toBeInstanceOf(ProviderError);

    await prisma.providerProfile.deleteMany({ where: { id: unbound.id } });
  });

  it("未审核或未上架的服务方在目录、详情与预约中均不可见", async () => {
    await prisma.providerProfile.update({
      where: { id: providerId },
      data: { status: "pending", isListed: false },
    });
    try {
      expect((await listListedProviders({ district: uniqueDistrict })).map((p) => p.id)).not.toContain(providerId);
      expect((await listBookableProviders({ district: uniqueDistrict })).map((p) => p.id)).not.toContain(providerId);
      expect(await getProviderDetails(providerId)).toBeNull();
      await expect(assertBookableProvider(providerId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await prisma.providerProfile.update({
        where: { id: providerId },
        data: { status: "approved", isListed: true },
      });
    }
  });
});

// Ensure the owner fixture is referenced so the compiler does not flag unused
// bindings when this file is compiled in strict mode.
void ownerUserId;
