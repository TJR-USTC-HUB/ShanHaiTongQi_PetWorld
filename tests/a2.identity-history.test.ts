import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { listIdentityHistory } from "@/server/identity/history";

const suffix = `history-${Date.now()}`;
let ownerId = "";
let sitterId = "";
let petId = "";
let providerId = "";
let orderId = "";
let sessionId = "";
let reportId = "";

describe("identity-scoped history", () => {
  beforeAll(async () => {
    const [owner, sitter] = await Promise.all([
      prisma.user.create({ data: { displayName: suffix, phone: `${suffix}-owner` } }),
      prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } }),
    ]);
    ownerId = owner.id; sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "历史猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], latitude: 39.98, longitude: 116.3, serviceRadiusM: 5000, demoFlag: true } });
    providerId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "COMPLETED", priceCents: 3000 } });
    orderId = order.id;
    const report = await prisma.reportV13.create({ data: { orderId, contractVersion: 1, snapshot: { tasks: [] }, status: "ACCEPTED" } });
    reportId = report.id;
    const session = await prisma.agentSession.create({ data: { ownerId, context: { referenceTime: "2030-01-01T00:00:00.000Z", pets: [], known: {}, sourceSpans: [] }, petDrafts: [], orderId } });
    sessionId = session.id;
  });

  it("filters owner sessions and sitter completed orders by the requested identity", async () => {
    const ownerHistory = await listIdentityHistory(ownerId, "owner");
    expect(ownerHistory.sessions?.map((item) => item.id)).toEqual([sessionId]);
    const sitterHistory = await listIdentityHistory(sitterId, "sitter");
    expect(sitterHistory.orders?.map((item) => item.id)).toEqual([orderId]);
    expect(sitterHistory.orders?.[0]).toMatchObject({ serviceType: "CAT_HOME_VISIT", status: "COMPLETED", priceCents: 3000, reportsV13: [{ id: reportId, status: "ACCEPTED" }] });
    const ownerAsSitter = await listIdentityHistory(ownerId, "sitter");
    expect(ownerAsSitter.orders).toEqual([]);
    const sitterAsOwner = await listIdentityHistory(sitterId, "owner");
    expect(sitterAsOwner.sessions).toEqual([]);
  });
});

afterAll(async () => {
  if (sessionId) await prisma.agentSession.delete({ where: { id: sessionId } });
  if (reportId) await prisma.reportV13.delete({ where: { id: reportId } });
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (sitterId) await prisma.user.delete({ where: { id: sitterId } });
});
