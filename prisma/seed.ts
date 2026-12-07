import { PrismaClient, ProviderStatus, ProviderType, UserRole } from "@prisma/client";
import { recordPetEvent } from "../src/server/pets/events";
import { DEMO_PHONES } from "../src/lib/demo-accounts";
import { seedNainiuDemoForUser } from "../src/server/pocket/demo-nainiu";

const prisma = new PrismaClient();
/** 演示用“全能宠托师”：服务半径近似不限，报价阶梯最后一档覆盖任意距离（价格同最后一档），保证任何订单都能看到并接单。 */
const ALL_RADIUS_M = 2_000_000_000;
/** 演示用“海淀猫咪专科”：近、便宜，只接猫的上门喂养；用来展示针对性推荐（专科优先，全能兜底）。 */
const SPECIALIST_TIERS = [{ maxDistanceM: 3000, priceCents: 2500 }, { maxDistanceM: 5000, priceCents: 3000 }];
const ALL_TIERS = [{ maxDistanceM: 3000, priceCents: 3000 }, { maxDistanceM: 5000, priceCents: 3500 }, { maxDistanceM: 7000, priceCents: 4000 }, { maxDistanceM: 9000, priceCents: 4500 }, { maxDistanceM: 2_000_000_000, priceCents: 4500 }];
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
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: c.id, type: ProviderType.business } }, update: { status: ProviderStatus.approved, isExample: true, isListed: true, linkedPublicPetIds: [tuanzi.id], latitude: 39.983, longitude: 116.307, serviceRadiusM: ALL_RADIUS_M, tierPricing: ALL_TIERS, districts: ["全国"], demoFlag: true, serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"], species: ["全部"] }, create: { userId: c.id, type: ProviderType.business, businessName: "山野照护示例店", serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"], species: ["全部"], districts: ["全国"], priceText: "示例价格：80 元/次", bio: "绑定演示账号 C 的全能宠托师：任何宠物、任何地区、三类服务都能接，可走正常预约流程。", status: ProviderStatus.approved, linkedPublicPetIds: [tuanzi.id], isExample: true, isListed: true, latitude: 39.983, longitude: 116.307, serviceRadiusM: ALL_RADIUS_M, tierPricing: ALL_TIERS, demoFlag: true } });
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: a.id, type: ProviderType.individual } }, update: { businessName: "演示照护者 A", status: ProviderStatus.approved, isExample: false, isListed: true, latitude: 39.975, longitude: 116.315, serviceRadiusM: 5000, demoFlag: true, serviceTypes: ["CAT_HOME_VISIT"] }, create: { userId: a.id, type: ProviderType.individual, businessName: "演示照护者 A", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例价格：60 元/次", bio: "演示照护者 A。", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: false, isListed: true, latitude: 39.975, longitude: 116.315, serviceRadiusM: 5000, demoFlag: true } });
  await prisma.providerProfile.upsert({ where: { userId_type: { userId: b.id, type: ProviderType.individual } }, update: { businessName: "海淀猫咪专科", status: ProviderStatus.approved, isExample: false, isListed: true, latitude: 39.990, longitude: 116.290, serviceRadiusM: 5000, tierPricing: SPECIALIST_TIERS, demoFlag: true, serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "专科价：25 元起/次", bio: "只做猫咪上门喂养：擅长怕生、挑食、老年猫，价格更低，就近优先。（演示：针对性推荐）" }, create: { userId: b.id, type: ProviderType.individual, businessName: "海淀猫咪专科", serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "专科价：25 元起/次", bio: "只做猫咪上门喂养：擅长怕生、挑食、老年猫，价格更低，就近优先。（演示：针对性推荐）", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: false, isListed: true, latitude: 39.990, longitude: 116.290, serviceRadiusM: 5000, tierPricing: SPECIALIST_TIERS, demoFlag: true } });
  await prisma.providerProfile.deleteMany({ where: { userId: "unbound-example", type: ProviderType.business } });
  const unboundExample = await prisma.providerProfile.findFirst({ where: { userId: null, type: ProviderType.business } });
  const unboundData = { userId: null, type: ProviderType.business, businessName: "未开通在线接单示例店", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["朝阳区"], priceText: "示例资料", bio: "该商家暂未开通在线接单（示例资料）", status: ProviderStatus.approved, linkedPublicPetIds: [], isExample: true, isListed: true, latitude: 39.93, longitude: 116.45, serviceRadiusM: 3000, demoFlag: true };
  if (unboundExample) await prisma.providerProfile.update({ where: { id: unboundExample.id }, data: unboundData }); else await prisma.providerProfile.create({ data: unboundData });
  await seedNainiuDemoForUser(a.id, { slug: "nainiu-demo", reuseExistingPet: true, createCompletedOrder: true });
  console.log("Seeded demo users A, B, C, Admin; naitang/tuanzi/nainiu cats and three bound demo providers plus one unbound catalog example.");
}

if (process.argv[1]?.endsWith("/prisma/seed.ts") || process.argv[1]?.endsWith("\\prisma\\seed.ts")) {
  seedDemo().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
