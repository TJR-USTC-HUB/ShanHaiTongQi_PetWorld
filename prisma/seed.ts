import { PrismaClient, ProviderStatus, ProviderType, UserRole } from "@prisma/client";
import { DEMO_PHONES } from "../src/lib/demo-accounts";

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

/** Owner demo account keeps login only -- no pets, addresses, orders, or provider profiles. */
async function clearOwnerDemoData(ownerId: string) {
  await prisma.order.deleteMany({ where: { ownerId } });
  await prisma.agentSession.deleteMany({ where: { ownerId } });
  await prisma.providerProfile.deleteMany({ where: { userId: ownerId } });
  await prisma.serviceAddress.deleteMany({ where: { ownerId } });
  await prisma.pet.deleteMany({ where: { ownerId } });
}

export async function seedDemo() {
  // A = 主人手测账号：仅账号本身，不注入任何业务模拟数据。
  const a = await upsertDemo("A", "演示主人");
  const b = await upsertDemo("B", "海淀猫咪专科");
  const c = await upsertDemo("C", "山野照护示例店");
  await upsertDemo("ADMIN", "演示管理员", UserRole.ADMIN);

  await clearOwnerDemoData(a.id);

  // Sitter mock data only: B specialist + C all-rounder + catalog unbound example.
  const tuanzi = await prisma.pet.upsert({
    where: { slug: "tuanzi-demo" },
    update: { ownerId: b.id, publicPrefs: { isPublic: true, showAvatar: true, showBio: true } },
    create: {
      ownerId: b.id,
      slug: "tuanzi-demo",
      name: "团子",
      species: "猫",
      birthApprox: "2021",
      profile: { bio: "温和的同城伙伴" },
      publicPrefs: { isPublic: true, showAvatar: true, showBio: true },
    },
  });
  await prisma.pet.deleteMany({ where: { slug: "doubao-demo" } });

  await prisma.providerProfile.upsert({
    where: { userId_type: { userId: c.id, type: ProviderType.business } },
    update: {
      status: ProviderStatus.approved,
      isExample: true,
      isListed: true,
      linkedPublicPetIds: [tuanzi.id],
      latitude: 39.983,
      longitude: 116.307,
      serviceRadiusM: ALL_RADIUS_M,
      tierPricing: ALL_TIERS,
      districts: ["全国"],
      demoFlag: true,
      serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"],
      species: ["全部"],
      businessName: "山野照护示例店",
      suspendedAt: null,
      suspendReason: null,
    },
    create: {
      userId: c.id,
      type: ProviderType.business,
      businessName: "山野照护示例店",
      serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"],
      species: ["全部"],
      districts: ["全国"],
      priceText: "示例价格：80 元/次",
      bio: "绑定演示账号 C 的全能宠托师：任何宠物、任何地区、三类服务都能接，可走正常预约流程。",
      status: ProviderStatus.approved,
      linkedPublicPetIds: [tuanzi.id],
      isExample: true,
      isListed: true,
      latitude: 39.983,
      longitude: 116.307,
      serviceRadiusM: ALL_RADIUS_M,
      tierPricing: ALL_TIERS,
      demoFlag: true,
    },
  });

  await prisma.providerProfile.upsert({
    where: { userId_type: { userId: b.id, type: ProviderType.individual } },
    update: {
      businessName: "海淀猫咪专科",
      status: ProviderStatus.approved,
      isExample: false,
      isListed: true,
      latitude: 39.990,
      longitude: 116.290,
      serviceRadiusM: 5000,
      tierPricing: SPECIALIST_TIERS,
      demoFlag: true,
      serviceTypes: ["PET_HOME_VISIT"],
      species: ["猫"],
      districts: ["海淀区"],
      priceText: "专科价：25 元起/次",
      bio: "只做猫咪上门喂养：擅长怕生、挑食、老年猫，价格更低，就近优先。（演示：针对性推荐）",
      suspendedAt: null,
      suspendReason: null,
    },
    create: {
      userId: b.id,
      type: ProviderType.individual,
      businessName: "海淀猫咪专科",
      serviceTypes: ["PET_HOME_VISIT"],
      species: ["猫"],
      districts: ["海淀区"],
      priceText: "专科价：25 元起/次",
      bio: "只做猫咪上门喂养：擅长怕生、挑食、老年猫，价格更低，就近优先。（演示：针对性推荐）",
      status: ProviderStatus.approved,
      linkedPublicPetIds: [],
      isExample: false,
      isListed: true,
      latitude: 39.990,
      longitude: 116.290,
      serviceRadiusM: 5000,
      tierPricing: SPECIALIST_TIERS,
      demoFlag: true,
    },
  });

  await prisma.providerProfile.deleteMany({ where: { userId: "unbound-example", type: ProviderType.business } });
  const unboundExample = await prisma.providerProfile.findFirst({ where: { userId: null, type: ProviderType.business } });
  const unboundData = {
    userId: null,
    type: ProviderType.business,
    businessName: "未开通在线接单示例店",
    serviceTypes: ["CAT_HOME_VISIT"],
    species: ["猫"],
    districts: ["朝阳区"],
    priceText: "示例资料",
    bio: "该商家暂未开通在线接单（示例资料）",
    status: ProviderStatus.approved,
    linkedPublicPetIds: [],
    isExample: true,
    isListed: true,
    latitude: 39.93,
    longitude: 116.45,
    serviceRadiusM: 3000,
    demoFlag: true,
  };
  if (unboundExample) await prisma.providerProfile.update({ where: { id: unboundExample.id }, data: unboundData });
  else await prisma.providerProfile.create({ data: unboundData });

  console.log("Seeded demo users A(owner login only), B/C(sitter mock), Admin; no owner mock pets/orders.");
}

if (process.argv[1]?.endsWith("/prisma/seed.ts") || process.argv[1]?.endsWith("\\prisma\\seed.ts")) {
  seedDemo().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
