import { PrismaClient, ProviderStatus, ProviderType, UserRole } from "@prisma/client";
import { recordPetEvent } from "../src/server/pets/events";
import { DEMO_PHONES } from "../src/lib/demo-accounts";

const prisma = new PrismaClient();
async function upsertDemo(demoKey: keyof typeof DEMO_PHONES, displayName: string, role: UserRole = UserRole.USER) {
  // 演示账号用固定手机号登录（验证码 DEV_OTP_CODE），登录页没有快捷按钮。
  const phone = DEMO_PHONES[demoKey];
  return prisma.user.upsert({ where: { demoKey }, update: { displayName, role, phone }, create: { demoKey, displayName, role, phone } });
}
export async function seedDemo() {
  const a = await upsertDemo("A", "演示用户 A");
  const b = await upsertDemo("B", "演示用户 B");
  const c = await upsertDemo("C", "演示用户 C");
  await upsertDemo("ADMIN", "演示管理员", UserRole.ADMIN);
  const milk = await prisma.pet.upsert({ where: { slug: "naitang-demo" }, update: { ownerId: a.id, publicPrefs: { isPublic: true, showAvatar: true, showBio: true, showBirthApprox: false } }, create: { ownerId: a.id, slug: "naitang-demo", name: "奶糖", species: "猫", birthApprox: "2022", profile: { bio: "怕生，熟悉后很亲人", diet: "早晚各一次，每次按主人确认的份量", careNotes: "进门后先安静适应" }, publicPrefs: { isPublic: true, showAvatar: true, showBio: true, showBirthApprox: false } } });
  const tuanzi = await prisma.pet.upsert({ where: { slug: "tuanzi-demo" }, update: { ownerId: b.id, publicPrefs: { isPublic: true, showAvatar: true, showBio: true } }, create: { ownerId: b.id, slug: "tuanzi-demo", name: "团子", species: "猫", birthApprox: "2021", profile: { bio: "温和的同城伙伴" }, publicPrefs: { isPublic: true, showAvatar: true, showBio: true } } });
  // V1.3 seed has exactly two test cats: 奶糖 (怕生、定量喂食) and 团子 (普通)。
  // Remove the pre-V1.3 dog fixture when seeding an existing local database.
  await prisma.pet.deleteMany({ where: { slug: "doubao-demo" } });
  await prisma.careEntry.deleteMany({ where: { petId: milk.id, type: "diet" } });
  const entry = await prisma.careEntry.create({ data: { petId: milk.id, type: "diet", value: "早晚各一次", note: "怕生，先安静适应", occurredAt: new Date(), createdBy: a.id } });
  await recordPetEvent(prisma, { petId: milk.id, type: "care_entry", refType: "CareEntry", refId: entry.id, occurredAt: entry.occurredAt, visibility: "PRIVATE" });
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: c.id, type: ProviderType.business } }, update: { status: ProviderStatus.approved, isExample: true, isListed: true, linkedPublicPetIds: [tuanzi.id], latitude: 39.983, longitude: 116.307, serviceRadiusM: 8000, demoFlag: true, serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"], species: ["猫", "狗", "鸟", "鱼", "兔", "仓鼠"] }, create: { userId: c.id, type: ProviderType.business, businessName: "山野照护示例店", serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"], species: ["猫", "狗", "鸟", "鱼", "兔", "仓鼠"], districts: ["海淀区"], priceText: "示例价格：80 元/次", bio: "绑定演示账号 C，可走正常预约流程。", status: ProviderStatus.approved, linkedPublicPetIds: [tuanzi.id], isExample: true, isListed: true, latitude: 39.983, longitude: 116.307, serviceRadiusM: 8000, demoFlag: true } });
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: a.id, type: ProviderType.individual } }, update: { businessName: "演示照护者 A", status: ProviderStatus.approved, isExample: false, isListed: true, latitude: 39.975, longitude: 116.315, serviceRadiusM: 5000, demoFlag: true, serviceTypes: ["CAT_HOME_VISIT"] }, create: { userId: a.id, type: ProviderType.individual, businessName: "演示照护者 A", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例价格：60 元/次", bio: "演示照护者 A。", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: false, isListed: true, latitude: 39.975, longitude: 116.315, serviceRadiusM: 5000, demoFlag: true } });
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: b.id, type: ProviderType.individual } }, update: { businessName: "演示照护者 B", status: ProviderStatus.approved, isExample: false, isListed: true, latitude: 39.990, longitude: 116.290, serviceRadiusM: 4000, demoFlag: true, serviceTypes: ["CAT_HOME_VISIT"] }, create: { userId: b.id, type: ProviderType.individual, businessName: "演示照护者 B", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例价格：70 元/次", bio: "演示照护者 B。", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: false, isListed: true, latitude: 39.990, longitude: 116.290, serviceRadiusM: 4000, demoFlag: true } });
  await prisma.providerProfile.deleteMany({ where: { userId: "unbound-example", type: ProviderType.business } });
  const unboundExample = await prisma.providerProfile.findFirst({ where: { userId: null, type: ProviderType.business } });
  const unboundData = { userId: null, type: ProviderType.business, businessName: "未开通在线接单示例店", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["朝阳区"], priceText: "示例资料", bio: "该商家暂未开通在线接单（示例资料）", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: true, isListed: true, latitude: 39.93, longitude: 116.45, serviceRadiusM: 3000, demoFlag: true };
  if (unboundExample) await prisma.providerProfile.update({ where: { id: unboundExample.id }, data: unboundData }); else await prisma.providerProfile.create({ data: unboundData });
  console.log("Seeded demo users A, B, C, Admin; two test cats and three bound demo providers plus one unbound catalog example.");
}

if (process.argv[1]?.endsWith("/prisma/seed.ts") || process.argv[1]?.endsWith("\\prisma\\seed.ts")) {
  seedDemo().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
