import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { calculateDistanceTierQuote, createOrder, listCandidateProviders, transitionOrder, acceptOrderByProvider, createCareContractVersion, approveCareContractVersion } from "@/server/orders/state-machine";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let petId = "";
let nearProviderId = "";
let nearProviderUserId = "";
let farProviderId = "";
let farProviderUserId = "";
const orderIds: string[] = [];

beforeAll(async () => {
  const [owner, nearUser, farUser] = await Promise.all([
    prisma.user.create({ data: { displayName: `A2 owner ${suffix}`, phone: `a2-owner-${suffix}` } }),
    prisma.user.create({ data: { displayName: `A2 near ${suffix}`, phone: `a2-near-${suffix}` } }),
    prisma.user.create({ data: { displayName: `A2 far ${suffix}`, phone: `a2-far-${suffix}` } }),
  ]);
  ownerId = owner.id;
  nearProviderUserId = nearUser.id;
  farProviderUserId = farUser.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug: `a2-pet-${suffix}`, name: "A2 奶糖", species: "猫", profile: {}, publicPrefs: {} } });
  petId = pet.id;
  const [near, far] = await Promise.all([
    prisma.providerProfile.create({ data: { userId: nearUser.id, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: "A2", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true, latitude: 39.980, longitude: 116.300, serviceRadiusM: 5_000 } }),
    prisma.providerProfile.create({ data: { userId: farUser.id, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: "A2", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true, latitude: 39.990, longitude: 116.300, serviceRadiusM: 50 } }),
  ]);
  nearProviderId = near.id;
  farProviderId = far.id;
});

describe("A2 order domain foundations", () => {
  it("uses inclusive distance tiers and rejects invalid distances", () => {
    const tiers = [{ maxDistanceM: 1_000, priceCents: 6_000 }, { maxDistanceM: 3_000, priceCents: 8_000 }];
    expect(calculateDistanceTierQuote(1_000, tiers).priceCents).toBe(6_000);
    expect(calculateDistanceTierQuote(1_001, tiers).priceCents).toBe(8_000);
    expect(() => calculateDistanceTierQuote(3_001, tiers)).toThrow("超出报价范围");
  });

  it("filters candidates by approval, type, species, district and own radius", async () => {
    const order = await createOrder({ ownerId, petId, source: "PLATFORM_MATCHED", district: "海淀区", pricingSnapshot: { serviceLocation: { latitude: 39.980, longitude: 116.300 } } });
    orderIds.push(order.id);
    const candidates = await listCandidateProviders(order.id, ownerId);
    expect(candidates.map((candidate) => candidate.providerId)).toContain(nearProviderId);
    expect(candidates.map((candidate) => candidate.providerId)).not.toContain(farProviderId);
    // 针对性推荐排序：专科优先、全能兜底；同类按距离从近到远
    expect(candidates.every((candidate, index) => index === 0 || (candidates[index - 1]!.specialty === candidate.specialty ? candidate.distanceM >= candidates[index - 1]!.distanceM : candidates[index - 1]!.specialty === "SPECIALIST"))).toBe(true);
  });

  it("requires owner protocol approval and provider acceptance before confirmed/in progress", async () => {
    const order = await createOrder({ ownerId, petId, source: "PLATFORM_MATCHED", providerId: nearProviderId, district: "海淀区", priceCents: 6_000, pricingSnapshot: { serviceLocation: { latitude: 39.980, longitude: 116.300 }, tierMaxDistanceM: 1_000 } });
    orderIds.push(order.id);
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `a2-needs-${suffix}` });
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `a2-plan-${suffix}` });
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PROVIDER_PENDING", idempotencyKey: `a2-pending-${suffix}` });
    await expect(transitionOrder({ orderId: order.id, actorId: nearProviderUserId, nextStatus: "CONFIRMED", idempotencyKey: `a2-no-contract-${suffix}` })).rejects.toMatchObject({ code: "CONFLICT" });
    const contract = await createCareContractVersion({ orderId: order.id, actorId: ownerId, content: { tasks: [{ code: "feed", title: "喂食", instruction: "按方案喂食", requiredEvidence: ["SINGLE"] }] }, contractHash: `a2-${suffix}` });
    await approveCareContractVersion(contract.id, ownerId);
    const accepted = await acceptOrderByProvider({ orderId: order.id, providerUserId: nearProviderUserId, idempotencyKey: `a2-accept-${suffix}` });
    expect(accepted.order.status).toBe("CONFIRMED");
    expect(accepted.visit.sitterId).toBe(nearProviderUserId);
    expect(accepted.tasks).toHaveLength(1);
    const inProgress = await transitionOrder({ orderId: order.id, actorId: nearProviderUserId, nextStatus: "IN_PROGRESS", idempotencyKey: `a2-start-${suffix}` });
    expect(inProgress.status).toBe("IN_PROGRESS");
  });
});

afterAll(async () => {
  if (orderIds.length) await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  if (farProviderId) await prisma.providerProfile.delete({ where: { id: farProviderId } });
  if (nearProviderId) await prisma.providerProfile.delete({ where: { id: nearProviderId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (farProviderUserId) await prisma.user.delete({ where: { id: farProviderUserId } });
  if (nearProviderUserId) await prisma.user.delete({ where: { id: nearProviderUserId } });
});
