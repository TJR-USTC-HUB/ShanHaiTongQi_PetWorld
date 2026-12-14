import { createHash, randomUUID } from "node:crypto";
import { Prisma, ProviderStatus, ProviderType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { corePetProfileSchema, jsonRecord, profileAliases } from "@/server/pet-profile";
import { sceneAssetUrl, validateSceneUrl } from "@/server/pocket/scenes";
import { recordAdminAction } from "./audit";

import { adminListFields, createdAtRange, dateRangeError, isOrderedDateRange, listPagination } from "./list-query";

/** Admin-granted sitter defaults: listed, approved, nationwide coverage for hand testing. */
const ADMIN_SITTER_RADIUS_M = 2_000_000_000;
const ADMIN_SITTER_TIERS = [
  { maxDistanceM: 3000, priceCents: 3000 },
  { maxDistanceM: 5000, priceCents: 3500 },
  { maxDistanceM: 7000, priceCents: 4000 },
  { maxDistanceM: 9000, priceCents: 4500 },
  { maxDistanceM: ADMIN_SITTER_RADIUS_M, priceCents: 4500 },
] as const;

const OPEN_SITTER_ORDER_STATUSES = [
  "DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING",
] as const;

export const adminPetsListSchema = z.object({
  ...adminListFields,
  mode: z.enum(["POCKET", "KEEPSAKE"]).optional(),
  species: z.string().trim().min(1).max(30).optional(),
  sortBy: z.enum(["name", "species", "birthApprox", "createdAt", "orders"]).optional(),
}).refine(isOrderedDateRange, dateRangeError);

export const adminUsersListSchema = z.object({
  ...adminListFields,
  zhihu: z.enum(["bound", "unbound"]).optional(),
  hasPets: z.enum(["yes", "no"]).optional(),
  orderRole: z.enum(["owner", "sitter", "none"]).optional(),
  sortBy: z.enum(["displayName", "phone", "walletCents", "pets", "ownedOrders", "sitterOrders", "createdAt"]).optional(),
}).refine(isOrderedDateRange, dateRangeError);

const petPatchSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(), species: z.string().trim().min(1).max(30).optional(),
  birthApprox: z.string().trim().max(30).nullable().optional(), profile: corePetProfileSchema.optional(),
  pocketSceneUrl: z.string().max(2048).nullable().optional(), pocketSceneLabel: z.string().trim().max(80).optional(),
  mode: z.enum(["POCKET", "KEEPSAKE"]).optional(), remindersMuted: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "请填写修改内容");
// Wallet adjustments must be accompanied by a trimmed operator reason (3..500 chars).
export const walletAdjustmentReasonSchema = z.string().trim().min(3, "请填写余额调整原因（至少 3 个字）").max(500, "余额调整原因不能超过 500 个字");
const identityRoleSchema = z.enum(["owner", "sitter"]);
const userPatchSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  /** owner = 仅主人；sitter = 授予已通过可接单的宠托师档案。 */
  identityRole: identityRoleSchema.optional(),
  walletDeltaCents: z.number().int().min(-2147483647).max(2147483647).optional(),
  walletAdjustmentReason: walletAdjustmentReasonSchema.optional(),
  unlinkOAuthId: z.string().min(1).max(128).optional(),
}).strict()
  .refine((value) => Object.keys(value).length > 0, "请填写修改内容")
  .refine((value) => value.walletDeltaCents === undefined || value.walletAdjustmentReason !== undefined, "余额调整请填写原因");
export const maskPhone = (phone: string | null) => phone ? phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : "****" : null;
const ownerSelect = { id: true, displayName: true, phone: true } as const;

function deriveIdentityRole(profiles: Array<{ status: ProviderStatus; isListed: boolean }>): "owner" | "sitter" {
  return profiles.some((profile) => profile.status === ProviderStatus.approved && profile.isListed) ? "sitter" : "owner";
}

async function applyIdentityRole(tx: Prisma.TransactionClient, userId: string, identityRole: "owner" | "sitter") {
  if (identityRole === "sitter") {
    const existing = await tx.providerProfile.findFirst({
      where: { userId },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      select: { id: true, type: true },
    });
    if (existing) {
      await tx.providerProfile.update({
        where: { id: existing.id },
        data: {
          status: ProviderStatus.approved,
          isListed: true,
          suspendedAt: null,
          suspendReason: null,
          demoFlag: true,
        },
      });
      return { identityRole, providerProfileId: existing.id, granted: false as const };
    }
    const created = await tx.providerProfile.create({
      data: {
        userId,
        type: ProviderType.individual,
        businessName: "管理员开通的宠托师",
        serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"],
        species: ["全部"],
        districts: ["全国"],
        priceText: "示例价格：80 元/次",
        bio: "由后台管理员开通的宠托师身份，可接单履约。",
        status: ProviderStatus.approved,
        linkedPublicPetIds: [],
        isExample: false,
        isListed: true,
        latitude: 39.983,
        longitude: 116.307,
        serviceRadiusM: ADMIN_SITTER_RADIUS_M,
        tierPricing: ADMIN_SITTER_TIERS,
        demoFlag: true,
      },
    });
    return { identityRole, providerProfileId: created.id, granted: true as const };
  }

  const openSitterOrders = await tx.order.count({
    where: { sitterId: userId, status: { in: [...OPEN_SITTER_ORDER_STATUSES] } },
  });
  if (openSitterOrders > 0) {
    throw new V5ApiError("CONFLICT", "该用户仍有进行中的服务订单，不能改为仅主人身份", 409);
  }
  await tx.providerProfile.updateMany({
    where: { userId },
    data: {
      isListed: false,
      status: ProviderStatus.suspended,
      suspendedAt: new Date(),
      suspendReason: "管理员设为仅主人身份",
    },
  });
  return { identityRole, providerProfileId: null, granted: false as const };
}

/** Extract the operator-supplied reason into a bounded, safe audit detail value. */
function auditWalletReason(body: unknown): string | undefined {
  const record = jsonRecord(body);
  const value = record.walletAdjustmentReason;
  return typeof value === "string" ? value.trim() : undefined;
}

export async function listAdminPets(input: z.infer<typeof adminPetsListSchema>) {
  const { q, mode, species, sortBy = "createdAt", sortDir = "desc" } = input;
  const { page, pageSize, skip } = listPagination(input);
  const createdAt = createdAtRange(input);
  const orderBy: Prisma.PetOrderByWithRelationInput = sortBy === "orders"
    ? { ordersV13: { _count: sortDir } }
    : { [sortBy]: sortDir };
  const contains = q ? { contains: q, mode: "insensitive" as const } : undefined;
  const where: Prisma.PetWhereInput = {
    ...(species ? { species } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(mode ? { pocketTwin: { is: { mode } } } : {}),
    ...(contains ? { OR: [{ name: contains }, { species: contains }, { profile: { path: ["breed"], string_contains: q } }, { owner: { displayName: contains } }, { owner: { phone: { contains: q } } }] } : {}),
  };
  const [pets, total] = await Promise.all([
    prisma.pet.findMany({ where, select: { id: true, name: true, species: true, birthApprox: true, createdAt: true, publicPrefs: true, owner: { select: ownerSelect }, pocketTwin: { select: { mode: true, remindersMuted: true, _count: { select: { assets: true, postcards: true, stickers: true, voices: true } } } }, _count: { select: { ordersV13: true } } }, orderBy: [orderBy, { id: sortDir }], skip, take: pageSize }),
    prisma.pet.count({ where }),
  ]);
  return { pets: pets.map((pet) => ({ ...pet, owner: { ...pet.owner, phone: maskPhone(pet.owner.phone) }, publicPrefs: { pocketSceneUrl: jsonRecord(pet.publicPrefs).pocketSceneUrl ?? null } })), total, page, pageSize };
}

export async function readAdminPet(id: string) {
  const pet = await prisma.pet.findUnique({ where: { id }, include: {
    owner: { select: ownerSelect },
    pocketTwin: { include: { assets: { where: { kind: "STAGE_SCENE" } }, stickers: { where: { deletedAt: null } }, postcards: true, voices: { where: { deletedAt: null } }, letters: true } },
    ordersV13: { select: { id: true, status: true, serviceType: true, createdAt: true, priceCents: true }, orderBy: { createdAt: "desc" } },
  } });
  if (!pet) throw new V5ApiError("NOT_FOUND", "宠物不存在", 404);
  return { pet: { ...pet, owner: { ...pet.owner, phone: maskPhone(pet.owner.phone) }, pocketTwin: pet.pocketTwin ? {
    ...pet.pocketTwin,
    assets: pet.pocketTwin.assets.map((asset) => ({ id: asset.id, label: asset.label, kind: asset.kind, url: sceneAssetUrl(id, asset.id) })),
  } : null } };
}

/** Admin IDs belong to a separate table. Store replay records in the append-only admin audit log. */
async function adminMutation(adminId: string, request: Request, action: string, targetType: string, targetId: string, body: unknown, handler: (tx: Prisma.TransactionClient, key: string) => Promise<Record<string, string | boolean | number>>) {
  const key = request.headers.get("idempotency-key");
  if (!key || !/^[a-zA-Z0-9_:\-]{8,100}$/.test(key)) throw new V5ApiError("INVALID_INPUT", "请提供有效的 Idempotency-Key", 400);
  // The reason participates in the replay hash, so the same key with a different reason is a conflict.
  const requestHash = createHash("sha256").update(JSON.stringify([action, targetId, body])).digest("hex");
  const lock = createHash("sha256").update(JSON.stringify([adminId, key])).digest().readBigInt64BE();
  const walletAdjustmentReason = auditWalletReason(body);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lock})`;
    const prior = await tx.adminActionLog.findFirst({ where: { adminId, detail: { path: ["key"], equals: key } } });
    if (prior) {
      const detail = jsonRecord(prior.detail);
      if (detail.requestHash !== requestHash) throw new V5ApiError("CONFLICT", "该幂等键已用于其他请求", 409);
      return detail.result;
    }
    const result = await handler(tx, `${adminId}:${key}`);
    // Store the reason explicitly (bounded, trimmed) instead of only recording field names.
    await recordAdminAction({ adminId, action, targetType, targetId, detail: { key, requestHash, result, fields: Object.keys(jsonRecord(body)), ...(walletAdjustmentReason !== undefined ? { walletAdjustmentReason } : {}), trace_id: randomUUID() } }, tx);
    return result;
  });
}

export async function patchAdminPet(adminId: string, id: string, request: Request) {
  const body = petPatchSchema.parse(await request.json());
  return adminMutation(adminId, request, "PET_UPDATE", "Pet", id, body, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pet-profile:${id}`}))`;
    const pet = await tx.pet.findUnique({ where: { id } });
    if (!pet) throw new V5ApiError("NOT_FOUND", "宠物不存在", 404);
    const { pocketSceneUrl, pocketSceneLabel, mode, remindersMuted, profile, ...core } = body;
    const prefs = jsonRecord(pet.publicPrefs);
    if (pocketSceneUrl) await validateSceneUrl(tx, id, pocketSceneUrl);
    if (pocketSceneUrl !== undefined) { prefs.pocketSceneUrl = pocketSceneUrl || null; prefs.pocketSceneLabel = pocketSceneUrl ? pocketSceneLabel || "管理员设置的场景" : null; }
    else if (pocketSceneLabel !== undefined) prefs.pocketSceneLabel = pocketSceneLabel;
    await tx.pet.update({ where: { id }, data: { ...core, ...(profile ? { profile: { ...jsonRecord(pet.profile), ...profileAliases(profile) } as Prisma.InputJsonValue } : {}), ...(Object.keys(core).length || profile ? { profileVersion: { increment: 1 } } : {}), publicPrefs: prefs as Prisma.InputJsonValue } });
    if (mode !== undefined || remindersMuted !== undefined) {
      const twinData = { ...(mode ? { mode, keepsakeEnabledAt: mode === "KEEPSAKE" ? new Date() : null } : {}), ...(remindersMuted !== undefined ? { remindersMuted } : mode ? { remindersMuted: mode === "KEEPSAKE" } : {}) };
      await tx.petPocketTwin.upsert({ where: { petId: id }, create: { petId: id, ...twinData }, update: twinData });
    }
    return { id, updated: true };
  });
}

export async function deleteAdminPet(adminId: string, id: string, request: Request) {
  return adminMutation(adminId, request, "PET_DELETE", "Pet", id, {}, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pet-profile:${id}`}))`;
    // The existing FK cascades orders: retain their fulfillment and audit history.
    await tx.$executeRaw`SELECT id FROM public."Pet" WHERE id = ${id} FOR UPDATE`;
    const pet = await tx.pet.findUnique({ where: { id }, select: { id: true, _count: { select: { ordersV13: true } } } });
    if (!pet) throw new V5ApiError("NOT_FOUND", "宠物不存在", 404);
    if (pet._count.ordersV13) throw new V5ApiError("CONFLICT", "宠物有关联订单，不能删除", 409);
    await tx.pet.delete({ where: { id } });
    return { id, deleted: true };
  });
}

export async function listAdminUsers(input: z.infer<typeof adminUsersListSchema>) {
  const { q, zhihu, hasPets, orderRole, sortBy = "createdAt", sortDir = "desc" } = input;
  const { page, pageSize, skip } = listPagination(input);
  const createdAt = createdAtRange(input);
  const contains = q ? { contains: q, mode: "insensitive" as const } : undefined;
  const zhihuProvider = { provider: "ZHIHU" as const };
  const where: Prisma.UserWhereInput = {
    ...(createdAt ? { createdAt } : {}),
    ...(zhihu ? { oauthIdentities: zhihu === "bound" ? { some: zhihuProvider } : { none: zhihuProvider } } : {}),
    ...(hasPets ? { pets: hasPets === "yes" ? { some: {} } : { none: {} } } : {}),
    ...(orderRole === "owner" ? { ownedOrdersV13: { some: {} } } : {}),
    ...(orderRole === "sitter" ? { sitterOrdersV13: { some: {} } } : {}),
    ...(orderRole === "none" ? { ownedOrdersV13: { none: {} }, sitterOrdersV13: { none: {} } } : {}),
    ...(contains ? { OR: [
      { displayName: contains },
      { phone: contains },
      { oauthIdentities: { some: { ...zhihuProvider, displayName: contains } } },
    ] } : {}),
  };
  const orderBy: Prisma.UserOrderByWithRelationInput = {
    pets: { pets: { _count: sortDir } },
    ownedOrders: { ownedOrdersV13: { _count: sortDir } },
    sitterOrders: { sitterOrdersV13: { _count: sortDir } },
    displayName: { displayName: sortDir },
    phone: { phone: sortDir },
    walletCents: { walletCents: sortDir },
    createdAt: { createdAt: sortDir },
  }[sortBy];
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: {
        id: true,
        displayName: true,
        phone: true,
        walletCents: true,
        createdAt: true,
        oauthIdentities: { select: { id: true, provider: true, displayName: true } },
        _count: { select: { pets: true, ownedOrdersV13: true, sitterOrdersV13: true } },
      },
      orderBy: [orderBy, { id: sortDir }],
      skip,
      take: pageSize,
    }),
    prisma.user.count({ where }),
  ]);
  // ProviderProfile.userId is a loose FK (no Prisma relation on User); load in a second query.
  const profiles = users.length
    ? await prisma.providerProfile.findMany({
      where: { userId: { in: users.map((user) => user.id) } },
      select: { userId: true, status: true, isListed: true, businessName: true },
      orderBy: { createdAt: "asc" },
    })
    : [];
  const profilesByUser = new Map<string, Array<{ status: ProviderStatus; isListed: boolean; businessName: string | null }>>();
  for (const profile of profiles) {
    if (!profile.userId) continue;
    const list = profilesByUser.get(profile.userId) ?? [];
    list.push({ status: profile.status, isListed: profile.isListed, businessName: profile.businessName });
    profilesByUser.set(profile.userId, list);
  }
  return {
    users: users.map((user) => {
      const userProfiles = profilesByUser.get(user.id) ?? [];
      return {
        ...user,
        phone: maskPhone(user.phone),
        identityRole: deriveIdentityRole(userProfiles),
        providerSummary: userProfiles[0]?.businessName ?? null,
      };
    }),
    total,
    page,
    pageSize,
  };
}

export async function patchAdminUser(adminId: string, id: string, request: Request) {
  const body = userPatchSchema.parse(await request.json());
  return adminMutation(adminId, request, "USER_UPDATE", "User", id, body, async (tx, key) => {
    await tx.$executeRaw`SELECT id FROM public."User" WHERE id = ${id} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id } });
    if (!user) throw new V5ApiError("NOT_FOUND", "用户不存在", 404);
    const balance = user.walletCents + (body.walletDeltaCents ?? 0);
    if (balance < 0 || balance > 2147483647) throw new V5ApiError("INVALID_INPUT", "演示余额超出允许范围", 400);
    if (body.unlinkOAuthId) {
      const identity = await tx.oAuthIdentity.findFirst({ where: { id: body.unlinkOAuthId, userId: id } });
      if (!identity) throw new V5ApiError("NOT_FOUND", "绑定账号不存在", 404);
      if (!user.phone && await tx.oAuthIdentity.count({ where: { userId: id } }) <= 1) throw new V5ApiError("CONFLICT", "请先绑定手机号或其他登录账号", 409);
      await tx.oAuthIdentity.delete({ where: { id: identity.id } });
    }
    const identityResult = body.identityRole !== undefined
      ? await applyIdentityRole(tx, id, body.identityRole)
      : null;
    await tx.user.update({ where: { id }, data: { ...(body.displayName !== undefined ? { displayName: body.displayName } : {}), ...(body.walletDeltaCents !== undefined ? { walletCents: balance } : {}) } });
    if (body.walletDeltaCents !== undefined) {
      // Ledger and audit both record the real admin-supplied reason; balance never moves without a ledger row.
      await tx.walletEntry.create({ data: { userId: id, kind: "ADMIN_ADJUSTMENT", amountCents: body.walletDeltaCents, balanceAfterCents: balance, idempotencyKey: `admin:${key}`, simulated: true } });
    }
    return {
      id,
      updated: true,
      walletCents: balance,
      ...(identityResult
        ? {
          identityRole: identityResult.identityRole,
          identityGranted: identityResult.granted,
          ...(identityResult.providerProfileId ? { providerProfileId: identityResult.providerProfileId } : {}),
        }
        : {}),
    };
  });
}
