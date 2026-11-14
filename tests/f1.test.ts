import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getPetCareContext, getPublicPet } from "@/server/pets/world";
import { requirePetOwner } from "@/server/pets/permissions";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = "";
let otherUserId = "";
let petId = "";
const slug = `f1-private-${suffix}`;

beforeAll(async () => {
  const owner = await prisma.user.create({ data: { displayName: `F1 owner ${suffix}`, phone: `f1-owner-${suffix}` } });
  const other = await prisma.user.create({ data: { displayName: `F1 other ${suffix}`, phone: `f1-other-${suffix}` } });
  ownerId = owner.id; otherUserId = other.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug, name: "F1 宠物", species: "猫", birthApprox: "2023", profile: { personality: "怕生", diet: "早晚各一次", careNotes: "先安静适应", secretAddress: "不应返回" }, publicPrefs: { isPublic: false, showDiet: true } } });
  petId = pet.id;
});

describe("F1 public/private pet views", () => {
  it("returns minimum private context only to the owner", async () => {
    const ownerContext = await getPetCareContext(petId, ownerId);
    expect(ownerContext).toEqual({ petId, name: "F1 宠物", species: "猫", birthApprox: "2023", profile: { personality: "怕生", diet: "早晚各一次", careNotes: "先安静适应" } });
    expect(ownerContext).not.toHaveProperty("profile.secretAddress");
    expect(await getPetCareContext(petId, otherUserId)).toBeNull();
    expect(await getPetCareContext(petId, null)).toBeNull();
    expect(await getPetCareContext("another-pet-id", ownerId)).toBeNull();
    await expect(requirePetOwner(otherUserId, petId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("uses a separate public whitelist and immediately revokes the old slug", async () => {
    expect(await getPublicPet(slug)).toBeNull();
    await prisma.pet.update({ where: { id: petId }, data: { publicPrefs: { isPublic: true, showDiet: true, showAvatar: false } } });
    const publicPet = await getPublicPet(slug);
    expect(publicPet).toEqual({ id: petId, slug, name: "F1 宠物", species: "猫", birthApprox: null, avatarUrl: null, publicBio: null, publicPersonality: null, publicDiet: "早晚各一次", publicCareNotes: null });
    expect(publicPet).not.toHaveProperty("profile");
    expect(publicPet).not.toHaveProperty("secretAddress");
    await prisma.pet.update({ where: { id: petId }, data: { publicPrefs: { isPublic: false, showDiet: true } } });
    expect(await getPublicPet(slug)).toBeNull();
  });
});

afterAll(async () => {
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
  if (otherUserId) await prisma.user.delete({ where: { id: otherUserId } });
  await prisma.$disconnect();
});
