import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { acceptOrderByProvider, appendOrderEvent, approveCareContractVersion, createCareContractVersion, createOrder, createVisitTasksForContract, transitionOrder } from "@/server/orders/state-machine";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let providerUserId = "";
let providerId = "";
let petId = "";
const orderIds: string[] = [];

beforeAll(async () => {
  const [owner, providerUser] = await Promise.all([
    prisma.user.create({ data: { displayName: `A1 owner ${suffix}`, phone: `a1-owner-${suffix}` } }),
    prisma.user.create({ data: { displayName: `A1 provider ${suffix}`, phone: `a1-provider-${suffix}` } }),
  ]);
  ownerId = owner.id;
  providerUserId = providerUser.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug: `a1-pet-${suffix}`, name: "A1 奶糖", species: "猫", profile: { diet: "40g" }, publicPrefs: {} } });
  petId = pet.id;
  const provider = await prisma.providerProfile.create({ data: { userId: providerUserId, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: "A1", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true, latitude: 39.98, longitude: 116.30, serviceRadiusM: 5000 } });
  providerId = provider.id;
});

describe("A1 V1.3 order chain", () => {
  it("enforces the complete order state machine, actor checks, events, and idempotency", async () => {
    const order = await createOrder({ ownerId, petId, source: "PLATFORM_MATCHED", district: "海淀区", requestRaw: "需要上门喂猫", priceCents: 8000, pricingSnapshot: { feeType: "SIMULATED" }, providerId });
    orderIds.push(order.id);
    const ownerSteps = ["NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"] as const;
    for (const [index, nextStatus] of ownerSteps.entries()) await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus, idempotencyKey: `owner-${index}` });
    await expect(transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "CONFIRMED", idempotencyKey: "wrong-actor" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const contract = await createCareContractVersion({ orderId: order.id, actorId: ownerId, content: { tasks: [{ code: "feed", title: "喂食", instruction: "按确认方案喂食", requiredEvidence: ["SINGLE"] }] }, contractHash: "a1-first-contract" });
    await approveCareContractVersion(contract.id, ownerId);
    const accepted = await acceptOrderByProvider({ orderId: order.id, providerUserId, idempotencyKey: "provider-confirm" });
    expect(accepted.order.status).toBe("CONFIRMED");
    expect(accepted.tasks).toHaveLength(1);
    await transitionOrder({ orderId: order.id, actorId: providerUserId, nextStatus: "IN_PROGRESS", idempotencyKey: "provider-start" });
    await transitionOrder({ orderId: order.id, actorId: providerUserId, nextStatus: "SUBMITTED", idempotencyKey: "provider-submit" });
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "ACCEPTANCE_PENDING", idempotencyKey: "owner-review" });
    await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "COMPLETED", idempotencyKey: "owner-complete" });
    await expect(transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "IN_PROGRESS", idempotencyKey: "invalid" })).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    const eventCount = await prisma.orderEventV13.count({ where: { orderId: order.id } });
    expect(eventCount).toBe(9);
    const first = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "ARCHIVED", idempotencyKey: "archive-once" });
    const retry = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "ARCHIVED", idempotencyKey: "archive-once" });
    expect(retry.id).toBe(first.id);
    expect(await prisma.orderEventV13.count({ where: { orderId: order.id, idempotencyKey: "archive-once" } })).toBe(1);
    const firstCustom = await appendOrderEvent({ orderId: order.id, actorId: ownerId, eventType: "CUSTOM", idempotencyKey: "request-once", payload: { value: 1 } });
    const retriedCustom = await appendOrderEvent({ orderId: order.id, actorId: ownerId, eventType: "DIFFERENT_EVENT", idempotencyKey: "request-once", payload: { value: 2 } });
    expect(retriedCustom.id).toBe(firstCustom.id);
  });

  it("creates immutable contract versions and keeps existing tasks on their original version", async () => {
    const order = await createOrder({ ownerId, petId, source: "MERCHANT_OWNED", district: "海淀区", providerId });
    orderIds.push(order.id);
    const first = await createCareContractVersion({ orderId: order.id, actorId: ownerId, content: { tasks: ["feed"] }, requiredEvidence: ["SINGLE"], contractHash: "hash-v1" });
    await approveCareContractVersion(first.id, ownerId);
    const visit = await createVisitTasksForContract({ orderId: order.id, actorId: ownerId, contractVersion: first.version, idempotencyKey: "tasks-once", tasks: [{ code: "feed", title: "喂食", instruction: "按方案喂食", requiredEvidence: ["SINGLE"] }] });
    const retriedVisit = await createVisitTasksForContract({ orderId: order.id, actorId: ownerId, contractVersion: first.version, idempotencyKey: "tasks-once", tasks: [{ code: "feed", title: "不同内容", instruction: "不应重复生成", requiredEvidence: ["SINGLE"] }] });
    expect(retriedVisit.visit.id).toBe(visit.visit.id);
    const second = await createCareContractVersion({ orderId: order.id, actorId: ownerId, content: { tasks: ["feed", "water"] }, requiredEvidence: ["BEFORE", "AFTER"], contractHash: "hash-v2" });
    expect(second.version).toBe(first.version + 1);
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: visit.tasks[0].id } })).contractVersion).toBe(first.version);
    expect(await prisma.careContractV13.count({ where: { orderId: order.id } })).toBe(2);
  });
});

afterAll(async () => {
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (providerUserId) await prisma.user.delete({ where: { id: providerUserId } });
  await prisma.$disconnect();
});
