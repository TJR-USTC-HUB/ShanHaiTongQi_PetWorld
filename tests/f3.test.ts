import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProviderStatus, ProviderType } from "@prisma/client";
import { prisma } from "@/server/db";
import { assertBookableProvider, createProviderApplication, getProviderDetails, listBookableProviders, listListedProviders, reviewProviderApplication } from "@/server/providers";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const userIds: string[] = [];
const applicationIds: string[] = [];
const profileIds: string[] = [];
let pendingUserId = "";
let rejectedUserId = "";
let adminId = "";
let approvedPetId = "";
let approvedProfileId = "";
let unboundProfileId = "";

beforeAll(async () => {
  const [pendingUser, rejectedUser, approvedUser, admin] = await Promise.all([
    prisma.user.create({ data: { displayName: `F3 pending ${suffix}`, phone: `f3-pending-${suffix}` } }),
    prisma.user.create({ data: { displayName: `F3 rejected ${suffix}`, phone: `f3-rejected-${suffix}` } }),
    prisma.user.create({ data: { displayName: `F3 approved ${suffix}`, phone: `f3-approved-${suffix}` } }),
    prisma.user.create({ data: { displayName: `F3 admin ${suffix}`, phone: `f3-admin-${suffix}`, role: "ADMIN" } }),
  ]);
  pendingUserId = pendingUser.id; rejectedUserId = rejectedUser.id; adminId = admin.id; userIds.push(pendingUser.id, rejectedUser.id, approvedUser.id, admin.id);
  const pendingPet = await prisma.pet.create({ data: { ownerId: pendingUser.id, slug: `f3-pending-pet-${suffix}`, name: "待审宠物", species: "猫", profile: {}, publicPrefs: { isPublic: true, showBio: true } } });
  const approvedPet = await prisma.pet.create({ data: { ownerId: approvedUser.id, slug: `f3-approved-pet-${suffix}`, name: "已审宠物", species: "狗", profile: { bio: "公开照护经验" }, publicPrefs: { isPublic: true, showBio: true } } });
  approvedPetId = approvedPet.id;
  const pendingApplication = await createProviderApplication({ applicantId: pendingUser.id, serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"], priceText: "80 元/次", bio: "待审核资料", linkedPublicPetIds: [pendingPet.id] });
  applicationIds.push(pendingApplication.id);
  const rejectedApplication = await createProviderApplication({ applicantId: rejectedUser.id, serviceTypes: ["boarding"], species: ["猫"], districts: ["朝阳区"], priceText: "100 元/晚", bio: "拒绝资料", linkedPublicPetIds: [] });
  applicationIds.push(rejectedApplication.id);
  const approvedProfile = await prisma.providerProfile.create({ data: { userId: approvedUser.id, type: ProviderType.individual, serviceTypes: ["home_feeding", "boarding"], species: ["狗"], districts: ["海淀区"], priceText: "90 元/次", bio: "已审核资料", status: ProviderStatus.approved, linkedPublicPetIds: [approvedPet.id], isListed: true } });
  approvedProfileId = approvedProfile.id; profileIds.push(approvedProfile.id);
  const unboundProfile = await prisma.providerProfile.create({ data: { userId: null, type: ProviderType.business, serviceTypes: ["boarding"], species: ["猫"], districts: ["朝阳区"], priceText: "示例价格", bio: "无操作账号示例", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: true, isListed: true } });
  unboundProfileId = unboundProfile.id; profileIds.push(unboundProfile.id);
});

describe("F3 provider market", () => {
  it("only exposes approved providers and makes the approved application bookable", async () => {
    const before = await listListedProviders();
    const pendingProfileBefore = await prisma.providerProfile.findFirstOrThrow({ where: { userId: pendingUserId } });
    expect(before.some((provider) => provider.id === pendingProfileBefore.id)).toBe(false);
    await reviewProviderApplication(applicationIds[0], adminId, "approved", "资料人工审核通过");
    const after = await listListedProviders({ serviceType: "home_feeding", district: "海淀区", species: "猫" });
    const pendingProfile = await prisma.providerProfile.findFirstOrThrow({ where: { userId: pendingUserId } });
    profileIds.push(pendingProfile.id);
    expect(after.some((provider) => provider.id === pendingProfile.id)).toBe(true);
    expect((await listBookableProviders({ status: "approved", serviceType: "home_feeding", district: "海淀区", species: "猫" })).some((provider) => provider.id === pendingProfile.id)).toBe(true);
    expect(await listBookableProviders({ status: "pending" })).toEqual([]);
    const rejected = await reviewProviderApplication(applicationIds[1], adminId, "rejected", "资料人工审核未通过");
    expect(rejected.status).toBe(ProviderStatus.rejected);
    const rejectedProfile = await prisma.providerProfile.findFirstOrThrow({ where: { userId: rejectedUserId } });
    profileIds.push(rejectedProfile.id);
    expect((await listListedProviders()).some((provider) => provider.id === rejectedProfile.id)).toBe(false);
  });

  it("filters unbound merchants from matching and refuses booking", async () => {
    const directory = await listListedProviders({ type: ProviderType.business, serviceType: "boarding", district: "朝阳区", species: "猫" });
    expect(directory.some((provider) => provider.id === unboundProfileId)).toBe(true);
    expect(directory.find((provider) => provider.id === unboundProfileId)?.hasBookingAccount).toBe(false);
    expect((await listBookableProviders({ type: ProviderType.business, serviceType: "boarding", district: "朝阳区", species: "猫" })).some((provider) => provider.id === unboundProfileId)).toBe(false);
    await expect(assertBookableProvider(unboundProfileId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("removes a linked public pet immediately when the provider cancels the association", async () => {
    const first = await getProviderDetails(approvedProfileId);
    expect(first?.publicPets.map((pet) => pet.id)).toEqual([approvedPetId]);
    await prisma.providerProfile.update({ where: { id: approvedProfileId }, data: { linkedPublicPetIds: [] } });
    const second = await getProviderDetails(approvedProfileId);
    expect(second?.publicPets).toEqual([]);
  });
});

afterAll(async () => {
  await prisma.providerApplication.deleteMany({ where: { id: { in: applicationIds } } });
  await prisma.providerProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});
