import { PrismaClient, ProviderStatus, ProviderType, UserRole } from "@prisma/client";
import { recordPetEvent } from "../src/server/pets/events";

const prisma = new PrismaClient();
async function upsertDemo(demoKey: string, displayName: string, role: UserRole = UserRole.USER) {
  return prisma.user.upsert({ where: { demoKey }, update: { displayName, role }, create: { demoKey, displayName, role, phone: `demo-${demoKey.toLowerCase()}` } });
}
async function main() {
  const a = await upsertDemo("A", "演示用户 A");
  const b = await upsertDemo("B", "演示用户 B");
  const c = await upsertDemo("C", "演示用户 C");
  await upsertDemo("ADMIN", "演示管理员", UserRole.ADMIN);
  const milk = await prisma.pet.upsert({ where: { slug: "naitang-demo" }, update: { ownerId: a.id }, create: { ownerId: a.id, slug: "naitang-demo", name: "奶糖", species: "猫", birthApprox: "2022", profile: { bio: "怕生，熟悉后很亲人", diet: "早晚各一次，每次按主人确认的份量", careNotes: "进门后先安静适应" }, publicPrefs: { isPublic: true, showAvatar: true, showBio: true, showBirthApprox: false } } });
  await prisma.pet.upsert({ where: { slug: "tuanzi-demo" }, update: { ownerId: b.id }, create: { ownerId: b.id, slug: "tuanzi-demo", name: "团子", species: "猫", birthApprox: "2021", profile: { bio: "温和的同城伙伴" }, publicPrefs: { isPublic: true, showAvatar: true, showBio: true } } });
  const cPet = await prisma.pet.upsert({ where: { slug: "doubao-demo" }, update: { ownerId: c.id, publicPrefs: { isPublic: true, showAvatar: true, showBio: true } }, create: { ownerId: c.id, slug: "doubao-demo", name: "豆包", species: "狗", birthApprox: "2020", profile: { bio: "演示账号 C 的公开宠物" }, publicPrefs: { isPublic: true, showAvatar: true, showBio: true } } });
  const entry = await prisma.careEntry.create({ data: { petId: milk.id, type: "diet", value: "早晚各一次", note: "怕生，先安静适应", occurredAt: new Date(), createdBy: a.id } });
  await recordPetEvent(prisma, { petId: milk.id, type: "care_entry", refType: "CareEntry", refId: entry.id, occurredAt: entry.occurredAt, visibility: "PRIVATE" });
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: c.id, type: ProviderType.business } }, update: { status: ProviderStatus.approved, isExample: true, isListed: true, linkedPublicPetIds: [cPet.id] }, create: { userId: c.id, type: ProviderType.business, businessName: "山野照护示例店", serviceTypes: ["home_feeding", "boarding"], species: ["猫", "狗"], districts: ["海淀区"], priceText: "示例价格：80 元/次", bio: "绑定演示账号 C，可走正常预约流程。", status: ProviderStatus.approved, linkedPublicPetIds: [cPet.id], isExample: true, isListed: true } });
  await prisma.providerProfile.deleteMany({ where: { userId: "unbound-example", type: ProviderType.business } });
  const unboundExample = await prisma.providerProfile.findFirst({ where: { userId: null, type: ProviderType.business } });
  const unboundData = { userId: null, type: ProviderType.business, businessName: "未开通在线接单示例店", serviceTypes: ["boarding"], species: ["猫"], districts: ["朝阳区"], priceText: "示例资料", bio: "该商家暂未开通在线接单（示例资料）", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: true, isListed: true };
  if (unboundExample) await prisma.providerProfile.update({ where: { id: unboundExample.id }, data: unboundData }); else await prisma.providerProfile.create({ data: unboundData });
  console.log("Seeded demo users A, B, C, Admin and two example providers.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
