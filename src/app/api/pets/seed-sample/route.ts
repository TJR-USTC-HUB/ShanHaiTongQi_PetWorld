import { randomBytes, randomUUID } from "node:crypto";
import { requireCurrentUser, v5JsonError, v5JsonOk } from "@/lib/auth/guard";
import { prisma } from "@/server/db";

/** 为新注册/新知乎登录用户按需一键导入示例宠物「奶糖」及初始明信片（事务原子写入，防半成品）。 */
export async function POST() {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.pet.findFirst({
        where: { ownerId: user.id },
        orderBy: { createdAt: "asc" },
      });
      if (existing) {
        return { pet: existing, created: false as const };
      }

      const slug = `naitang-${randomBytes(4).toString("hex")}`;
      const pet = await tx.pet.create({
        data: {
          ownerId: user.id,
          slug,
          name: "奶糖",
          species: "猫",
          birthApprox: "2022",
          profile: {
            breed: "银渐层",
            personality: "慢热、爱蹭手，喜欢在纸箱旁悄悄观察人类",
            diet: "早晚各一次，每次定量 40g 干粮，禁喂生食和零食",
            careTips: "进门穿鞋套、先给它五分钟适应时间，换温水并清理猫砂",
            healthSummary: "已完成常规免疫，精神状态良好",
          },
          publicPrefs: { showProfile: false, showTimeline: false },
        },
      });

      await tx.careEntry.create({
        data: {
          petId: pet.id,
          type: "diet",
          value: "早晚各一次 40g 干粮",
          note: "按主人确认的定量喂食，禁喂零食",
          occurredAt: new Date(),
          createdBy: user.id,
          reviewStatus: "CONFIRMED",
          source: "MANUAL",
        },
      });

      await tx.reminder.create({
        data: {
          petId: pet.id,
          title: "晚间定量喂干粮 40g + 换温水",
          dueAt: new Date(Date.now() + 6 * 3600 * 1000),
          status: "pending",
        },
      });

      const twin = await tx.petPocketTwin.create({
        data: {
          petId: pet.id,
          mode: "POCKET",
          appearancePrompt: "圆脸暖色调银渐层猫咪，慢热粘人，喜欢趴在书桌边看主人工作",
        },
      });

      await tx.petCarePostcard.create({
        data: {
          twinId: twin.id,
          sourceType: "DAILY_NOTE",
          sourceRefId: `sample-postcard-${pet.id}`,
          title: "今天也乖乖干饭啦",
          storyText: "今天来了个穿鞋套的宠托师，我先躲在纸箱后观察了五分钟，看他老老实实倒了 40g 干粮还换了温水，就勉强原谅他啦～你在外面别太累，我在家乖着呢。",
          assetIds: [],
          modelMode: "real",
          modelProvider: "deepseek",
          profileVersion: 1,
          status: "UNREAD",
        },
      });

      return { pet, created: true as const };
    });

    return v5JsonOk(result, traceId, result.created ? 201 : 200);
  } catch (error) {
    return v5JsonError(error, traceId);
  }
}
