import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { markProviderDeparted } from "@/server/orders/state-machine";

const suffix = `departure-${Date.now()}`;
let ownerId = "";
let sitterId = "";
let petId = "";
let providerId = "";
let orderId = "";

describe("provider departure event", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    ownerId = owner.id; sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "出发猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], demoFlag: true } });
    providerId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED" } });
    orderId = order.id;
  });

  it("allows only the assigned provider and is idempotent", async () => {
    const first = await markProviderDeparted({ orderId, providerUserId: sitterId, idempotencyKey: `depart:${suffix}` });
    const second = await markProviderDeparted({ orderId, providerUserId: sitterId, idempotencyKey: `depart:${suffix}` });
    expect(first.id).toBe(second.id);
    expect(first.eventType).toBe("PROVIDER_DEPARTED");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "PROVIDER_DEPARTED" } })).toBe(1);
    await expect(markProviderDeparted({ orderId, providerUserId: ownerId, idempotencyKey: `depart-owner:${suffix}` })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

afterAll(async () => {
  if (orderId) await prisma.orderEventV13.deleteMany({ where: { orderId } });
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (sitterId) await prisma.user.delete({ where: { id: sitterId } });
});
