import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createProviderApplication, reviewProviderApplication } from "@/server/providers";
import {
  acceptOrderByProvider,
  approveCareContractVersion,
  createCareContractVersion,
  createOrder,
  listCandidateProviders,
  transitionOrder,
} from "@/server/orders/state-machine";
import { getProductOrder, listProviderTaskOffers, providerAcceptProductOrder } from "@/server/orders/product-system";
import { getSitterOverview } from "@/server/providers/sitter-overview";
import { listIdentityHistory } from "@/server/identity/history";

const suffix = `a3-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let applicantId = "";
let providerId = "";
let providerUserId = "";
let outsiderId = "";
let petId = "";
let orderId = "";
let unassignedOrderId = "";
let matchingOrderId = "";
let applicationId = "";

describe("provider registration and task history", () => {
  beforeAll(async () => {
    const [owner, applicant, providerUser, outsider] = await Promise.all([
      prisma.user.create({ data: { displayName: `${suffix} owner`, phone: `${suffix}-owner` } }),
      prisma.user.create({ data: { displayName: `${suffix} applicant`, phone: `${suffix}-applicant` } }),
      prisma.user.create({ data: { displayName: `${suffix} provider`, phone: `${suffix}-provider` } }),
      prisma.user.create({ data: { displayName: `${suffix} outsider`, phone: `${suffix}-outsider` } }),
    ]);
    ownerId = owner.id;
    applicantId = applicant.id;
    providerUserId = providerUser.id;
    outsiderId = outsider.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: `${suffix}-pet`, name: "A3 测试猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;

    const application = await createProviderApplication({
      applicantId,
      serviceTypes: ["CAT_HOME_VISIT"],
      species: ["猫"],
      districts: ["海淀区"],
      priceText: "80 元/次",
      bio: "资料人工审核测试",
      linkedPublicPetIds: [],
    });
    applicationId = application.id;

    const provider = await prisma.providerProfile.create({
      data: {
        userId: providerUserId,
        type: "individual",
        serviceTypes: ["CAT_HOME_VISIT"],
        species: ["猫"],
        districts: ["海淀区"],
        priceText: "80 元/次",
        bio: "任务列表测试服务方",
        status: "approved",
        isListed: true,
        linkedPublicPetIds: [],
        latitude: 39.98,
        longitude: 116.3,
        serviceRadiusM: 5_000,
        demoFlag: true,
      },
    });
    providerId = provider.id;
  });

  it("creates a pending profile on first provider registration", async () => {
    const application = await prisma.providerApplication.findUniqueOrThrow({ where: { id: applicationId } });
    const profile = await prisma.providerProfile.findFirstOrThrow({ where: { userId: applicantId, type: "individual" } });
    expect(application.status).toBe("pending");
    expect(profile.status).toBe("pending");
    expect(profile.isListed).toBe(false);
  });

  it("lists a newly approved provider as a matching candidate", async () => {
    await reviewProviderApplication(applicationId, ownerId, "approved", "资料已核验");
    const profile = await prisma.providerProfile.update({ where: { id: (await prisma.providerApplication.findUniqueOrThrow({ where: { id: applicationId }, select: { profileId: true } })).profileId! }, data: { latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000 } });
    const order = await createOrder({ ownerId, petId, source: "PLATFORM_MATCHED", district: "海淀区", pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } });
    matchingOrderId = order.id;
    const candidates = await listCandidateProviders(order.id, ownerId);
    expect(candidates.map((candidate) => candidate.providerId)).toContain(profile.id);
  });

  it("keeps an accepted order in active tasks, then exposes it in history after completion", async () => {
    const order = await createOrder({
      ownerId,
      petId,
      providerId,
      source: "PLATFORM_MATCHED",
      district: "海淀区",
      priceCents: 8_000,
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    });
    orderId = order.id;
    await transitionOrder({ orderId, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `${suffix}-needs` });
    await transitionOrder({ orderId, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `${suffix}-plan` });
    const contract = await createCareContractVersion({
      orderId,
      actorId: ownerId,
      content: { tasks: [{ code: "feed", title: "喂食", instruction: "按方案喂食", requiredEvidence: ["PHOTO"] }] },
      contractHash: `${suffix}-contract`,
    });
    await approveCareContractVersion(contract.id, ownerId);
    await transitionOrder({ orderId, actorId: ownerId, nextStatus: "PROVIDER_PENDING", idempotencyKey: `${suffix}-provider-pending` });

    const accepted = await acceptOrderByProvider({ orderId, providerUserId, quoteCents: 8_000, idempotencyKey: `${suffix}-accept` });
    expect(accepted.order.status).toBe("CONFIRMED");
    expect(accepted.tasks.length).toBe(1);

    const active = await prisma.order.findMany({ where: { providerId, status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"] } }, select: { id: true, status: true } });
    expect(active).toContainEqual({ id: orderId, status: "CONFIRMED" });
    expect((await listIdentityHistory(providerUserId, "sitter")).orders).toEqual([]);

    await transitionOrder({ orderId, actorId: providerUserId, nextStatus: "IN_PROGRESS", idempotencyKey: `${suffix}-in-progress` });
    await transitionOrder({ orderId, actorId: providerUserId, nextStatus: "SUBMITTED", idempotencyKey: `${suffix}-submitted` });
    await transitionOrder({ orderId, actorId: ownerId, nextStatus: "ACCEPTANCE_PENDING", idempotencyKey: `${suffix}-acceptance` });
    await transitionOrder({ orderId, actorId: ownerId, nextStatus: "COMPLETED", idempotencyKey: `${suffix}-completed` });

    const activeAfter = await prisma.order.findMany({ where: { providerId, status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"] } }, select: { id: true } });
    expect(activeAfter.some((item) => item.id === orderId)).toBe(false);
    const history = await listIdentityHistory(providerUserId, "sitter");
    expect(history.orders?.map((item) => item.id)).toContain(orderId);
  });

  it("only shows a public preview of an unassigned task until the owner selects a sitter", async () => {
    const order = await createOrder({
      ownerId,
      petId,
      source: "PLATFORM_MATCHED",
      district: "海淀区",
      priceCents: 8_000,
      requestRaw: "家门密码 123456，电话 13800000000",
      addressRef: "私人地址引用",
      serviceAddressSnapshot: { district: "海淀区", detail: "私人门牌 99 号" },
      pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
    });
    unassignedOrderId = order.id;
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `${suffix}-open-needs` });
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `${suffix}-open-plan` });
    const contract = await createCareContractVersion({
      orderId: order.id,
      actorId: ownerId,
      content: { tasks: [{ code: "feed", title: "喂食", instruction: "按方案喂食", requiredEvidence: ["PHOTO"] }] },
      contractHash: `${suffix}-open-contract`,
    });
    await approveCareContractVersion(contract.id, ownerId);
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PROVIDER_PENDING", idempotencyKey: `${suffix}-open-provider-pending` });

    const inbox = await listProviderTaskOffers(providerUserId);
    expect(inbox.recommended.map((item) => item.id)).toContain(order.id);
    const overview = await getSitterOverview({ id: providerUserId, displayName: "A3 测试宠托师" });
    expect(overview.recommended.map((item) => item.id)).toContain(order.id);
    expect(JSON.stringify(overview.recommended)).not.toContain("123456");
    expect(JSON.stringify(overview.recommended)).not.toContain("私人门牌");
    const preview = await getProductOrder(order.id, providerUserId);
    expect(preview.viewerRole).toBe("provider");
    expect(preview.addressRef).toBeNull();
    expect(preview.requestRaw).toBeNull();
    expect(preview.serviceAddress).toBeNull();
    expect(preview.contracts).toHaveLength(0);
    expect(preview.contractReview.current).toBeNull();
    expect(JSON.stringify(preview)).not.toContain("123456");
    expect(JSON.stringify(preview)).not.toContain("私人门牌");
    await expect(getProductOrder(order.id, outsiderId)).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(providerAcceptProductOrder(order.id, providerUserId, prisma, { contractId: contract.id, contractHash: "a".repeat(64), quoteCents: 8_000, acceptQuote: true, acceptCancellationTerms: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true, providerId: true, sitterId: true } }))).toMatchObject({ status: "PROVIDER_PENDING", providerId: null, sitterId: null });
  });
});

afterAll(async () => {
  if (unassignedOrderId) await prisma.order.delete({ where: { id: unassignedOrderId } });
  if (matchingOrderId) await prisma.order.delete({ where: { id: matchingOrderId } });
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (applicationId) await prisma.providerApplication.delete({ where: { id: applicationId } });
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } });
  if (applicantId) await prisma.providerProfile.deleteMany({ where: { userId: applicantId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (applicantId) await prisma.user.delete({ where: { id: applicantId } });
  if (providerUserId) await prisma.user.delete({ where: { id: providerUserId } });
  if (outsiderId) await prisma.user.delete({ where: { id: outsiderId } });
});
