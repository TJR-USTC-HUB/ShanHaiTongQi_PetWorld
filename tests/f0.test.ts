import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { recordPetEvent } from "@/server/pets/events";
import { canReadPet } from "@/server/pets/permissions";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let userA: { id: string };
let userB: { id: string };
let petA: { id: string };

describe("F0 permissions and PetEvent", () => {
  it("keeps PetEvent idempotent and enforces pet ownership", async () => {
    userA = await prisma.user.create({ data: { displayName: `测试 A ${suffix}`, phone: `test-a-${suffix}` } });
    userB = await prisma.user.create({ data: { displayName: `测试 B ${suffix}`, phone: `test-b-${suffix}` } });
    petA = await prisma.pet.create({ data: { ownerId: userA.id, slug: `test-${suffix}`, name: "测试宠物", species: "猫", profile: {}, publicPrefs: {} } });
    expect(await canReadPet(userA.id, petA.id)).toBe(true);
    expect(await canReadPet(userB.id, petA.id)).toBe(false);
    const input = { petId: petA.id, type: "care_entry" as const, refType: "CareEntry", refId: `entry-${suffix}` };
    const first = await recordPetEvent(prisma, input);
    const second = await recordPetEvent(prisma, input);
    expect(first.id).toBe(second.id);
    expect(await prisma.petEvent.count({ where: { petId: petA.id } })).toBe(1);
  });

  it("rejects duplicate activity participation rows", async () => {
    const activity = await prisma.activity.create({ data: { hostUserId: userA.id, title: "测试活动", district: "海淀区", placePublicName: "公共场所", startsAt: new Date(Date.now() + 86400000), capacity: 10 } });
    await prisma.activityParticipation.create({ data: { activityId: activity.id, userId: userB.id } });
    await expect(prisma.activityParticipation.create({ data: { activityId: activity.id, userId: userB.id } })).rejects.toMatchObject({ code: "P2002" });
  });
});

afterAll(async () => {
  if (userA?.id) await prisma.user.delete({ where: { id: userA.id } });
  if (userB?.id) await prisma.user.delete({ where: { id: userB.id } });
  await prisma.$disconnect();
});
