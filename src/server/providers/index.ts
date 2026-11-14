import { ProviderStatus, ProviderType } from "@prisma/client";
import { prisma } from "@/server/db";
import { getPublicPetsByIds, listOwnedPublicPets, type PublicPetView } from "@/server/pets/world";

export type ProviderMarketFilters = {
  serviceType?: string;
  district?: string;
  species?: string;
  type?: ProviderType;
  status?: ProviderStatus;
};

export class ProviderError extends Error {
  constructor(public readonly code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT", message: string) { super(message); }
}

function arrayHas(value: string[] | undefined, item: string | undefined) { return !item || Boolean(value?.includes(item)); }
function normalizeServiceTypes(value: string[] | undefined) {
  const normalized = (value ?? []).map((item) => item === "home_feeding" || item === "boarding" ? "CAT_HOME_VISIT" : item);
  return [...new Set(normalized)];
}

export type ProviderCard = {
  id: string;
  type: ProviderType;
  serviceTypes: string[];
  species: string[];
  districts: string[];
  priceText: string;
  bio: string;
  businessName: string | null;
  status: ProviderStatus;
  isExample: boolean;
  isListed: boolean;
  hasBookingAccount: boolean;
};

function toCard(profile: { id: string; type: ProviderType; serviceTypes: string[]; species: string[]; districts: string[]; priceText: string; bio: string; businessName: string | null; status: ProviderStatus; isExample: boolean; isListed: boolean; userId: string | null }): ProviderCard {
  return { id: profile.id, type: profile.type, serviceTypes: normalizeServiceTypes(profile.serviceTypes), species: profile.species, districts: profile.districts, priceText: profile.priceText, bio: profile.bio, businessName: profile.businessName, status: profile.status, isExample: profile.isExample, isListed: profile.isListed, hasBookingAccount: Boolean(profile.userId) };
}

/** Directory visibility is intentionally stricter than an admin list: approved and listed only. */
export async function listListedProviders(filters: ProviderMarketFilters = {}): Promise<ProviderCard[]> {
  const profiles = await prisma.providerProfile.findMany({ where: { status: ProviderStatus.approved, isListed: true, ...(filters.type ? { type: filters.type } : {}) }, orderBy: [{ isExample: "desc" }, { createdAt: "asc" }] });
  return profiles.filter((profile) => arrayHas(normalizeServiceTypes(profile.serviceTypes), filters.serviceType === "home_feeding" || filters.serviceType === "boarding" ? "CAT_HOME_VISIT" : filters.serviceType) && arrayHas(profile.districts, filters.district) && arrayHas(profile.species, filters.species)).map(toCard);
}

/** F4 uses this function for matching; unbound example merchants are not bookable matches. */
export async function listBookableProviders(filters: ProviderMarketFilters = {}): Promise<ProviderCard[]> {
  if (filters.status && filters.status !== ProviderStatus.approved) return [];
  const profiles = await prisma.providerProfile.findMany({ where: { status: ProviderStatus.approved, isListed: true, userId: { not: null }, ...(filters.type ? { type: filters.type } : {}) }, orderBy: { createdAt: "asc" } });
  return profiles.filter((profile) => arrayHas(normalizeServiceTypes(profile.serviceTypes), filters.serviceType === "home_feeding" || filters.serviceType === "boarding" ? "CAT_HOME_VISIT" : filters.serviceType) && arrayHas(profile.districts, filters.district) && arrayHas(profile.species, filters.species)).map(toCard);
}

export async function getProviderDetails(id: string) {
  const profile = await prisma.providerProfile.findFirst({ where: { id, status: ProviderStatus.approved, isListed: true } });
  if (!profile) return null;
  const publicPets = await getPublicPetsByIds(profile.linkedPublicPetIds);
  return { ...toCard(profile), publicPets };
}

export async function assertBookableProvider(id: string) {
  const profile = await prisma.providerProfile.findUnique({ where: { id } });
  if (!profile || profile.status !== ProviderStatus.approved || !profile.isListed) throw new ProviderError("FORBIDDEN", "该服务方尚未通过资料人工审核或已下架");
  if (!profile.userId) throw new ProviderError("FORBIDDEN", "该商家暂未开通在线接单（示例资料）");
  return profile;
}

export async function createProviderApplication(input: { applicantId: string; serviceTypes: string[]; species: string[]; districts: string[]; priceText: string; bio: string; linkedPublicPetIds: string[] }) {
  const ownedPublicPets = await getPublicPetsByIds(input.linkedPublicPetIds, input.applicantId);
  if (ownedPublicPets.length !== input.linkedPublicPetIds.length) throw new ProviderError("FORBIDDEN", "只能关联自己已公开的宠物主页");
  const existing = await prisma.providerApplication.findFirst({ where: { applicantId: input.applicantId, status: ProviderStatus.pending } });
  if (existing) throw new ProviderError("CONFLICT", "已有一份待审核资料");
  const serviceTypes = ["CAT_HOME_VISIT"];
  const profile = await prisma.providerProfile.upsert({ where: { userId_type: { userId: input.applicantId, type: ProviderType.individual } }, update: { serviceTypes, species: input.species, districts: input.districts, priceText: input.priceText, bio: input.bio, linkedPublicPetIds: input.linkedPublicPetIds, status: ProviderStatus.pending, isListed: false }, create: { userId: input.applicantId, type: ProviderType.individual, serviceTypes, species: input.species, districts: input.districts, priceText: input.priceText, bio: input.bio, linkedPublicPetIds: input.linkedPublicPetIds, status: ProviderStatus.pending, isListed: false } });
  return prisma.providerApplication.create({ data: { applicantId: input.applicantId, profileId: profile.id, serviceTypes, species: input.species, districts: input.districts, priceText: input.priceText, bio: input.bio } });
}

export async function listAdminProviders() {
  const [providers, applications] = await Promise.all([
    prisma.providerProfile.findMany({ orderBy: [{ status: "asc" }, { createdAt: "asc" }] }),
    prisma.providerApplication.findMany({ orderBy: { createdAt: "desc" } }),
  ]);
  return { providers, applications };
}

export async function reviewProviderApplication(applicationId: string, reviewerId: string, status: "approved" | "rejected", reviewReason: string) {
  const application = await prisma.providerApplication.findUnique({ where: { id: applicationId } });
  if (!application) throw new ProviderError("NOT_FOUND", "审核资料不存在");
  return prisma.$transaction(async (tx) => {
    const updated = await tx.providerApplication.update({ where: { id: applicationId }, data: { status, reviewReason, reviewedBy: reviewerId, reviewedAt: new Date() } });
    if (application.profileId) await tx.providerProfile.update({ where: { id: application.profileId }, data: { status, isListed: status === ProviderStatus.approved } });
    return updated;
  });
}

export async function setProviderListed(id: string, isListed: boolean) {
  const profile = await prisma.providerProfile.findUnique({ where: { id } });
  if (!profile) throw new ProviderError("NOT_FOUND", "服务方不存在");
  if (profile.status !== ProviderStatus.approved && isListed) throw new ProviderError("FORBIDDEN", "只有通过资料人工审核的服务方才能上架");
  return prisma.providerProfile.update({ where: { id }, data: { isListed } });
}

export async function listApplicantPublicPets(userId: string): Promise<PublicPetView[]> {
  return listOwnedPublicPets(userId);
}
