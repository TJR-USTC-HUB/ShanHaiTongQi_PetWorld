import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { recordPetEvent } from "@/server/pets/events";
import { canReadPet, requirePetOwner } from "@/server/pets/permissions";
import { createPetFriend } from "@/server/pets/friends";
import { ensureDirectConversation } from "@/server/messaging";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let userA: { id: string };
let userB: { id: string };
let petA: { id: string };
let petB: { id: string };

describe("F0 permissions, idempotency, and unique constraints", () => {
  it("keeps PetEvent idempotent and enforces pet ownership", async () => {
    userA = await prisma.user.create({ data: { displayName: `测试 A ${suffix}`, phone: `test-a-${suffix}` } });
    userB = await prisma.user.create({ data: { displayName: `测试 B ${suffix}`, phone: `test-b-${suffix}` } });
    petA = await prisma.pet.create({ data: { ownerId: userA.id, slug: `test-a-${suffix}`, name: "测试宠物 A", species: "猫", profile: {}, publicPrefs: {} } });
    petB = await prisma.pet.create({ data: { ownerId: userB.id, slug: `test-b-${suffix}`, name: "测试宠物 B", species: "猫", profile: {}, publicPrefs: {} } });
    expect(await canReadPet(userA.id, petA.id)).toBe(true);
    expect(await canReadPet(userB.id, petA.id)).toBe(false);
    await expect(requirePetOwner(userB.id, petA.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const input = { petId: petA.id, type: "care_entry" as const, refType: "CareEntry", refId: `entry-${suffix}` };
    const first = await recordPetEvent(prisma, input);
    const second = await recordPetEvent(prisma, input);
    expect(first.id).toBe(second.id);
    expect(await prisma.petEvent.count({ where: { petId: petA.id } })).toBe(1);
  });

  it("rejects the declared duplicate business keys", async () => {
    const activity = await prisma.activity.create({ data: { hostUserId: userA.id, title: "测试活动", district: "海淀区", placePublicName: "公共场所", startsAt: new Date(Date.now() + 86400000), capacity: 10 } });
    await prisma.activityParticipation.create({ data: { activityId: activity.id, userId: userB.id } });
    await expect(prisma.activityParticipation.create({ data: { activityId: activity.id, userId: userB.id } })).rejects.toMatchObject({ code: "P2002" });

    await prisma.providerProfile.create({ data: { userId: userA.id, type: "individual", serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"], priceText: "测试", bio: "测试" } });
    await expect(prisma.providerProfile.create({ data: { userId: userA.id, type: "individual", serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"], priceText: "测试", bio: "测试" } })).rejects.toMatchObject({ code: "P2002" });

    await createPetFriend(prisma, { petId: petA.id, otherPetId: petB.id, requestedBy: userA.id });
    await expect(createPetFriend(prisma, { petId: petB.id, otherPetId: petA.id, requestedBy: userB.id })).rejects.toMatchObject({ code: "P2002" });

    const direct = await ensureDirectConversation(prisma, userA.id, userB.id);
    const reversedDirect = await ensureDirectConversation(prisma, userB.id, userA.id);
    expect(reversedDirect.id).toBe(direct.id);
    expect(await prisma.conversation.count({ where: { directKey: direct.directKey } })).toBe(1);
    const low = userA.id < userB.id ? userA.id : userB.id;
    const high = userA.id < userB.id ? userB.id : userA.id;
    await expect(prisma.conversation.create({ data: { type: "direct", directKey: `${low}:${high}`, directUserLow: low, directUserHigh: high } })).rejects.toMatchObject({ code: "P2002" });

    const conversation = await prisma.conversation.create({ data: { type: "group" } });
    await prisma.conversationMember.create({ data: { conversationId: conversation.id, userId: userA.id } });
    await expect(prisma.conversationMember.create({ data: { conversationId: conversation.id, userId: userA.id } })).rejects.toMatchObject({ code: "P2002" });

    const help = await prisma.helpRequest.create({ data: { ownerId: userA.id, petId: petA.id, type: "临时照看", district: "海淀区", description: "测试" } });
    await prisma.helpResponse.create({ data: { requestId: help.id, responderUserId: userB.id } });
    await expect(prisma.helpResponse.create({ data: { requestId: help.id, responderUserId: userB.id } })).rejects.toMatchObject({ code: "P2002" });

    const request = await prisma.serviceRequest.create({ data: { ownerId: userA.id, petId: petA.id, type: "home_feeding", district: "海淀区", startAt: new Date(Date.now() + 86400000) } });
    const booking = await prisma.booking.create({ data: { requestId: request.id, providerId: "provider-test", ownerId: userA.id, petId: petA.id } });
    await prisma.visit.create({ data: { bookingId: booking.id, clientRequestId: "client-1", taskResults: {}, mediaIds: [] } });
    await expect(prisma.visit.create({ data: { bookingId: booking.id, clientRequestId: "client-1", taskResults: {}, mediaIds: [] } })).rejects.toMatchObject({ code: "P2002" });
    await prisma.review.create({ data: { bookingId: booking.id, authorUserId: userA.id, rating: 5 } });
    await expect(prisma.review.create({ data: { bookingId: booking.id, authorUserId: userA.id, rating: 4 } })).rejects.toMatchObject({ code: "P2002" });
  });
});

afterAll(async () => {
  if (userA?.id) await prisma.user.delete({ where: { id: userA.id } });
  if (userB?.id) await prisma.user.delete({ where: { id: userB.id } });
  await prisma.$disconnect();
});
