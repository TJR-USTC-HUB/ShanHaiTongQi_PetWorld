import { Prisma, ProviderStatus, ProviderType, type ProviderApplication } from "@prisma/client";
import { ALL_SPECIES } from "@/lib/contracts/service-type";
import { isDeepStrictEqual } from "node:util";
import { prisma } from "@/server/db";
import { filterActiveIds } from "@/server/admin/managed-state";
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
/** 地区：服务方写“全国/全球”表示不限；物种：写“全部/所有/任意/全能”表示不限（演示的全能宠托师）。 */
const areaHas = (value: string[] | undefined, item: string | undefined) => !item || Boolean(value?.some((area) => area === "全国" || area === "全球" || area === item));
const speciesHas = (value: string[] | undefined, item: string | undefined) => !item || Boolean(value?.some((name) => ALL_SPECIES.test(name.trim()) || name === item));
function normalizeServiceTypes(value: string[] | undefined) {
  const normalized = (value ?? []).map((item) => item === "home_feeding" || item === "boarding" || item === "CAT_HOME_VISIT" ? "PET_HOME_VISIT" : item);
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

/** Directory visibility is intentionally stricter than an admin list: approved and listed only, and never archived/disabled by admin state. */
export async function listListedProviders(filters: ProviderMarketFilters = {}): Promise<ProviderCard[]> {
  const profiles = await prisma.providerProfile.findMany({ where: { status: ProviderStatus.approved, isListed: true, ...(filters.type ? { type: filters.type } : {}) }, orderBy: [{ isExample: "desc" }, { createdAt: "asc" }] });
  const matching = profiles.filter((profile) => arrayHas(normalizeServiceTypes(profile.serviceTypes), normalizeServiceTypes(filters.serviceType ? [filters.serviceType] : undefined)[0]) && areaHas(profile.districts, filters.district) && speciesHas(profile.species, filters.species));
  if (matching.length === 0) return [];
  const { activeIds } = await filterActiveIds("providers", matching.map((profile) => profile.id));
  const active = new Set(activeIds);
  return matching.filter((profile) => active.has(profile.id)).map(toCard);
}

/** F4 uses this function for matching; unbound example merchants are not bookable matches. */
export async function listBookableProviders(filters: ProviderMarketFilters = {}): Promise<ProviderCard[]> {
  if (filters.status && filters.status !== ProviderStatus.approved) return [];
  const profiles = await prisma.providerProfile.findMany({ where: { status: ProviderStatus.approved, isListed: true, userId: { not: null }, ...(filters.type ? { type: filters.type } : {}) }, orderBy: { createdAt: "asc" } });
  const matching = profiles.filter((profile) => arrayHas(normalizeServiceTypes(profile.serviceTypes), normalizeServiceTypes(filters.serviceType ? [filters.serviceType] : undefined)[0]) && areaHas(profile.districts, filters.district) && speciesHas(profile.species, filters.species));
  if (matching.length === 0) return [];
  const { activeIds } = await filterActiveIds("providers", matching.map((profile) => profile.id));
  const active = new Set(activeIds);
  return matching.filter((profile) => active.has(profile.id)).map(toCard);
}

export async function getProviderDetails(id: string) {
  const profile = await prisma.providerProfile.findFirst({ where: { id, status: ProviderStatus.approved, isListed: true } });
  if (!profile) return null;
  const { activeIds } = await filterActiveIds("providers", [profile.id]);
  if (!activeIds.includes(profile.id)) return null;
  const publicPets = await getPublicPetsByIds(profile.linkedPublicPetIds);
  return { ...toCard(profile), publicPets };
}

export async function assertBookableProvider(id: string) {
  const profile = await prisma.providerProfile.findUnique({ where: { id } });
  if (!profile || profile.status !== ProviderStatus.approved || !profile.isListed) throw new ProviderError("FORBIDDEN", "该服务方尚未通过资料人工审核或已下架");
  const { activeIds } = await filterActiveIds("providers", [profile.id]);
  // Admin archive/disable gates booking; error copy must not reveal which state was applied.
  if (!activeIds.includes(profile.id)) throw new ProviderError("FORBIDDEN", "该服务方当前不可预约");
  if (!profile.userId) throw new ProviderError("FORBIDDEN", "该商家暂未开通在线接单（示例资料）");
  return profile;
}

export type ProviderApplicationInput = {
  applicantId: string; serviceTypes: string[]; species: string[]; districts: string[];
  priceText: string; bio: string; linkedPublicPetIds: string[];
  businessName?: string;
  originLatitude?: number; originLongitude?: number; serviceRadiusM?: number;
  tierPricing?: { maxDistanceM: number; priceCents: number }[];
  healthReportMediaId?: string; healthReportIssuedAt?: string; healthReportExpiresAt?: string;
  experienceDocumentIds?: string[];
};

/** Free-save fields: never change application status / listing; no admin review queue. */
export type SitterFreeProfileInput = {
  userId: string;
  businessName?: string;
  bio?: string;
  species?: string[];
  experienceDocumentIds?: string[];
};

/** 服务方声明的服务类型：上门喂养照护、洗护美容、遛狗；没有声明有效值时按上门喂养照护。 */
export function declaredServiceTypes(value: string[] | undefined): string[] {
  const valid = ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"].filter((type) => value?.includes(type));
  return valid.length ? valid : ["PET_HOME_VISIT"];
}
function sameSubmission(row: Awaited<ReturnType<typeof prisma.providerApplication.findFirst>>, input: ProviderApplicationInput, linkedPublicPetIds: string[]) {
  if (!row) return false;
  const same = (left: unknown, right: unknown) => isDeepStrictEqual(left, right);
  return same(normalizeServiceTypes(row.serviceTypes), declaredServiceTypes(input.serviceTypes)) && same(row.species, input.species) &&
    same(row.districts, input.districts) && same(linkedPublicPetIds, input.linkedPublicPetIds) &&
    row.priceText === input.priceText && row.bio === input.bio &&
    (input.originLatitude == null || row.originLatitude === input.originLatitude) &&
    (input.originLongitude == null || row.originLongitude === input.originLongitude) &&
    (input.serviceRadiusM == null || row.serviceRadiusM === input.serviceRadiusM) &&
    (!input.tierPricing || same(row.tierPricing, input.tierPricing)) &&
    (!input.healthReportMediaId || row.healthReportMediaId === input.healthReportMediaId) &&
    (!input.healthReportIssuedAt || row.healthReportIssuedAt?.getTime() === new Date(input.healthReportIssuedAt).getTime()) &&
    (!input.healthReportExpiresAt || row.healthReportExpiresAt?.getTime() === new Date(input.healthReportExpiresAt).getTime());
}

export async function createProviderApplication(input: ProviderApplicationInput) {
  const ownedPublicPets = await getPublicPetsByIds(input.linkedPublicPetIds, input.applicantId);
  if (ownedPublicPets.length !== input.linkedPublicPetIds.length) throw new ProviderError("FORBIDDEN", "只能关联自己已公开的宠物主页");
  const serviceTypes = declaredServiceTypes(input.serviceTypes);
  if ((input.originLatitude == null) !== (input.originLongitude == null)) throw new ProviderError("CONFLICT", "出发点经纬度需要一并填写");
  if (input.originLatitude != null && (input.originLatitude < -90 || input.originLatitude > 90 ||
    input.originLongitude! < -180 || input.originLongitude! > 180)) throw new ProviderError("CONFLICT", "出发点坐标不合法");
  if (input.serviceRadiusM != null && (!Number.isInteger(input.serviceRadiusM) || input.serviceRadiusM < 500 || input.serviceRadiusM > 20000)) {
    throw new ProviderError("CONFLICT", "服务半径不合法");
  }
  if (input.tierPricing && input.tierPricing.some((tier) =>
    !Number.isInteger(tier.maxDistanceM) || tier.maxDistanceM < 1 || tier.maxDistanceM > 20000 ||
    !Number.isInteger(tier.priceCents) || tier.priceCents < 0 || tier.priceCents > 1000000)) {
    throw new ProviderError("CONFLICT", "阶梯报价不合法");
  }
  if (input.tierPricing && input.tierPricing.some((tier, index) =>
    index > 0 && (tier.maxDistanceM <= input.tierPricing![index - 1].maxDistanceM || tier.priceCents < input.tierPricing![index - 1].priceCents))) {
    throw new ProviderError("CONFLICT", "阶梯报价距离应递增，价格不能倒挂");
  }
  const latest = await prisma.providerApplication.findFirst({ where: { applicantId: input.applicantId }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] });
  if (latest?.status === ProviderStatus.pending) {
    const profile = latest.profileId ? await prisma.providerProfile.findUnique({ where: { id: latest.profileId } }) : null;
    if (sameSubmission(latest, input, profile?.linkedPublicPetIds ?? [])) return latest;
    // Allow re-submit while pending (edit then 提交审核 again); still stays in review queue.
  }
  const document = input.healthReportMediaId ? await prisma.providerDocument.findUnique({ where: { id: input.healthReportMediaId } }) : null;
  if (input.healthReportMediaId && (!document || document.applicantId !== input.applicantId || document.type !== "HEALTH_REPORT")) {
    throw new ProviderError("FORBIDDEN", "只能提交自己上传的体检报告");
  }
  const experienceIds = Array.from(new Set(input.experienceDocumentIds ?? []));
  const experienceDocs = experienceIds.length
    ? await prisma.providerDocument.findMany({ where: { id: { in: experienceIds }, applicantId: input.applicantId, type: "EXPERIENCE_PROOF" } })
    : [];
  if (experienceDocs.length !== experienceIds.length) {
    throw new ProviderError("FORBIDDEN", "只能提交自己上传的经验材料");
  }
  const businessName = input.businessName?.trim() || undefined;
  try {
  return await prisma.$transaction(async (tx) => {
    const profile = await tx.providerProfile.upsert({
      where: { userId_type: { userId: input.applicantId, type: ProviderType.individual } },
      update: {
        serviceTypes, species: input.species, districts: input.districts,
        priceText: input.priceText, bio: input.bio, linkedPublicPetIds: input.linkedPublicPetIds,
        status: ProviderStatus.pending, isListed: false,
        ...(businessName != null ? { businessName } : {}),
        ...(input.originLatitude != null ? { latitude: input.originLatitude, longitude: input.originLongitude } : {}),
        ...(input.serviceRadiusM != null ? { serviceRadiusM: input.serviceRadiusM } : {}),
      },
      create: {
        userId: input.applicantId, type: ProviderType.individual,
        serviceTypes, species: input.species, districts: input.districts,
        priceText: input.priceText, bio: input.bio, linkedPublicPetIds: input.linkedPublicPetIds,
        status: ProviderStatus.pending, isListed: false,
        businessName: businessName ?? null,
        latitude: input.originLatitude ?? null, longitude: input.originLongitude ?? null,
        serviceRadiusM: input.serviceRadiusM ?? null,
      },
    });
    const data = {
      profileId: profile.id, serviceTypes, species: input.species,
      districts: input.districts, priceText: input.priceText, bio: input.bio,
      ...(input.originLatitude != null ? { originLatitude: input.originLatitude, originLongitude: input.originLongitude } : {}),
      ...(input.serviceRadiusM != null ? { serviceRadiusM: input.serviceRadiusM } : {}),
      ...(input.tierPricing ? { tierPricing: input.tierPricing as Prisma.InputJsonValue } : {}),
      ...(input.healthReportMediaId ? { healthReportMediaId: input.healthReportMediaId } : {}),
      ...(input.healthReportIssuedAt ? { healthReportIssuedAt: new Date(input.healthReportIssuedAt) } : {}),
      ...(input.healthReportExpiresAt ? { healthReportExpiresAt: new Date(input.healthReportExpiresAt) } : {}),
    };
    let row: ProviderApplication;
    if (latest) {
      const claimed = await tx.providerApplication.updateMany({
        where: { id: latest.id, version: latest.version, status: latest.status },
        data: { ...data, version: { increment: 1 }, status: ProviderStatus.pending,
          reviewReason: null, reviewedBy: null, reviewedAt: null },
      });
      if (claimed.count !== 1) throw new ProviderError("CONFLICT", "申请已变更，请刷新后重试");
      row = await tx.providerApplication.findUniqueOrThrow({ where: { id: latest.id } });
    } else {
      row = await tx.providerApplication.create({ data: { applicantId: input.applicantId, ...data } });
    }
    if (document) await tx.providerDocument.update({ where: { id: document.id }, data: {
      applicationId: row.id, providerId: profile.id, status: "SUBMITTED",
      issuedAt: input.healthReportIssuedAt ? new Date(input.healthReportIssuedAt) : document.issuedAt,
      expiresAt: input.healthReportExpiresAt ? new Date(input.healthReportExpiresAt) : document.expiresAt,
    } });
    if (experienceDocs.length) {
      await tx.providerDocument.updateMany({
        where: { id: { in: experienceDocs.map((item) => item.id) }, applicantId: input.applicantId },
        data: { applicationId: row.id, providerId: profile.id, status: "SUBMITTED" },
      });
    }
    return row;
  });
  } catch (error) {
    if (error instanceof ProviderError && error.code !== "CONFLICT" ||
      error instanceof Prisma.PrismaClientKnownRequestError && error.code !== "P2002") throw error;
    const current = await prisma.providerApplication.findFirst({ where: { applicantId: input.applicantId, status: ProviderStatus.pending }, orderBy: { updatedAt: "desc" } });
    const profile = current?.profileId ? await prisma.providerProfile.findUnique({ where: { id: current.profileId } }) : null;
    if (sameSubmission(current, input, profile?.linkedPublicPetIds ?? [])) return current!;
    throw error;
  }
}

export async function getLatestProviderApplication(applicantId: string) {
  const row = await prisma.providerApplication.findFirst({ where: { applicantId }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] });
  if (!row) return null;
  return {
    id: row.id, status: row.status, version: row.version, reviewReason: row.reviewReason,
    serviceTypes: row.serviceTypes, species: row.species, districts: row.districts,
    priceText: row.priceText, bio: row.bio, originLatitude: row.originLatitude,
    originLongitude: row.originLongitude, serviceRadiusM: row.serviceRadiusM,
    tierPricing: row.tierPricing, healthReportMediaId: row.healthReportMediaId,
    healthReportIssuedAt: row.healthReportIssuedAt, healthReportExpiresAt: row.healthReportExpiresAt,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    /** Review-gated fields only; bio/species/businessName free-saves do not bump this. */
    reviewGated: true as const,
  };
}

/** Patch free fields only. Does not create/bump ProviderApplication or change status/isListed. */
export async function updateSitterFreeProfile(input: SitterFreeProfileInput) {
  const businessName = input.businessName !== undefined ? input.businessName.trim() : undefined;
  const bio = input.bio !== undefined ? input.bio.trim() : undefined;
  const species = input.species?.map((item) => item.trim()).filter(Boolean);
  if (businessName !== undefined && (businessName.length < 1 || businessName.length > 80)) {
    throw new ProviderError("CONFLICT", "对外服务名不合法");
  }
  if (bio !== undefined && (bio.length < 1 || bio.length > 2000)) {
    throw new ProviderError("CONFLICT", "经验说明不合法");
  }
  if (species && !species.length) throw new ProviderError("CONFLICT", "适用宠物不能为空");
  const experienceIds = Array.from(new Set(input.experienceDocumentIds ?? []));
  const experienceDocs = experienceIds.length
    ? await prisma.providerDocument.findMany({ where: { id: { in: experienceIds }, applicantId: input.userId, type: "EXPERIENCE_PROOF" } })
    : [];
  if (experienceDocs.length !== experienceIds.length) {
    throw new ProviderError("FORBIDDEN", "只能提交自己上传的经验材料");
  }
  return prisma.$transaction(async (tx) => {
    const existing = await tx.providerProfile.findFirst({ where: { userId: input.userId, type: ProviderType.individual } });
    const profile = existing
      ? await tx.providerProfile.update({
          where: { id: existing.id },
          data: {
            ...(businessName !== undefined ? { businessName } : {}),
            ...(bio !== undefined ? { bio } : {}),
            ...(species ? { species } : {}),
          },
        })
      : await tx.providerProfile.create({
          data: {
            userId: input.userId,
            type: ProviderType.individual,
            businessName: businessName || null,
            bio: bio || "（草稿，尚未提交审核）",
            species: species ?? [],
            serviceTypes: ["PET_HOME_VISIT"],
            districts: [],
            priceText: "待完善",
            linkedPublicPetIds: [],
            status: ProviderStatus.pending,
            isListed: false,
          },
        });
    if (experienceDocs.length) {
      await tx.providerDocument.updateMany({
        where: { id: { in: experienceDocs.map((item) => item.id) }, applicantId: input.userId },
        data: { providerId: profile.id, status: "SUBMITTED" },
      });
    }
    return profile;
  });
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
